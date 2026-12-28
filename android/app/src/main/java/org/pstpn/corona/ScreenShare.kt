package org.pstpn.corona

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.*
import android.util.Base64
import android.util.Base64OutputStream
import android.webkit.WebView
import java.io.ByteArrayOutputStream
import java.util.UUID

// Only the foreground call may ask for a new grant. A delayed picker result
// cannot be reused by a later call, even if its JavaScript token is identical.
internal class ScreenShare(private val web: () -> WebView?) {
    private inner class Delivery(val number: Int, val done: (Boolean) -> Unit) : Runnable {
        override fun run() {
            if (acknowledge === this) complete(number, false)
        }
    }

    private var request = ""
    private var acknowledge: Delivery? = null
    private val handler = Handler(Looper.getMainLooper())
    private var token = 0
    private var picking = false
    private var service: ProjectionService? = null
    var showPicker: ((Intent) -> Unit)? = null

    fun start(id: Int): Boolean {
        val view = web() ?: return false
        val launch = showPicker ?: return false
        if (id <= 0 || token != 0 || picking || !view.hasWindowFocus()) return false
        request = UUID.randomUUID().toString()
        token = id
        picking = true
        return try {
            launch(
                view.context
                    .getSystemService(MediaProjectionManager::class.java)
                    .createScreenCaptureIntent()
            )
            true
        } catch (_: RuntimeException) {
            picking = false
            stop(id)
            false
        }
    }

    fun result(code: Int, data: Intent?) {
        if (!picking) return
        picking = false
        val view = web()
        if (token == 0 || view == null) return
        if (code != Activity.RESULT_OK || data == null) {
            stop()
            return
        }
        try {
            check(pending == null)
            pending = this
            val context = view.context
            context.startForegroundService(
                Intent(context, ProjectionService::class.java)
                    .putExtra("request", request)
                    .putExtra("consent", data)
            )
        } catch (_: RuntimeException) {
            stop(failed = true)
        }
    }

    fun attach(owner: ProjectionService): Int {
        pending = null
        service = owner
        return token
    }

    fun frame(number: Int, script: String, done: (Boolean) -> Unit) {
        if (token == 0 || acknowledge != null) {
            done(false)
            return
        }
        val delivery = Delivery(number, done)
        acknowledge = delivery
        try {
            val view = checkNotNull(web())
            check(handler.postDelayed(delivery, 5000))
            view.evaluateJavascript(script, null)
        } catch (_: RuntimeException) {
            complete(number, false)
        }
    }

    fun complete(number: Int, ok: Boolean) {
        val delivery = acknowledge?.takeIf { it.number == number } ?: return
        acknowledge = null
        handler.removeCallbacks(delivery)
        delivery.done(ok)
    }

    fun stop(id: Int = token, failed: Boolean = false) {
        if (id != token || id == 0) return
        token = 0
        acknowledge?.let { complete(it.number, true) }
        if (pending === this) pending = null
        val owner = service
        service = null
        owner?.finishProjection()
        try {
            web()?.evaluateJavascript("window.screenEnded?.($id,$failed)", null)
        } catch (_: RuntimeException) {
            // The renderer can disappear while a frame is being delivered.
        }
    }

    companion object {
        private var pending: ScreenShare? = null

        fun waiting(id: String?): ScreenShare? = pending?.takeIf {
            it.request == id && it.token != 0
        }
    }
}

// Buffers and pacing belong to a single grant and its worker. Cleanup for an
// old projection must never recycle the next projection's bitmap.
private class ScreenEncoder(token: Int) {
    private val thread = HandlerThread("Presentation").apply { start() }
    val handler = Handler(thread.looper)
    val slot = ScreenFrameSlot()
    private val pixels = ScreenPixels()
    private var bitmap: Bitmap? = null
    private val prefix = "window.screenFrame($token,'".toByteArray()
    private val script = ByteArrayOutputStream()
    val mailbox = ScreenMailbox<Image>()

    fun copy(image: Image): Bitmap {
        val plane = image.planes.first()
        val width = image.width
        val height = image.height
        val buffer = pixels.read(plane.buffer, width, height, plane.pixelStride, plane.rowStride)
        val frame =
            bitmap?.takeIf { it.width == width && it.height == height }
                ?: run {
                    bitmap?.recycle()
                    Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { bitmap = it }
                }
        check(frame.byteCount == buffer.remaining())
        frame.copyPixelsFromBuffer(buffer)
        return frame
    }

    fun encode(frame: Bitmap, number: Int): String {
        // Stream JPEG bytes directly into the reusable script buffer. Only the
        // finished string crosses to the UI thread.
        script.reset()
        script.write(prefix)
        Base64OutputStream(script, Base64.NO_WRAP or Base64.NO_CLOSE).use {
            check(frame.compress(Bitmap.CompressFormat.JPEG, 76, it))
        }
        check(script.size() > prefix.size)
        script.write(
            "').then(ok=>CoronaAndroid.displayResult($number,ok),()=>CoronaAndroid.displayResult($number,false))"
                .toByteArray()
        )
        return script.toString("US-ASCII")
    }

    fun retire(source: ImageReader?) {
        mailbox.clear { handler.removeCallbacks(it) }
        source?.close()
    }

    fun close(source: ImageReader?) {
        slot.cancel()
        handler.post {
            retire(source)
            bitmap?.recycle()
            bitmap = null
        }
        thread.quitSafely()
    }
}

// This private service lives only for the consented display. It never captures
// system sound or saves images. Android's system stop action revokes the grant.
class ProjectionService : android.app.Service() {
    private val main = Handler(Looper.getMainLooper())
    private var call: ScreenShare? = null
    private val stopAction = "stop." + UUID.randomUUID()
    private var projection: MediaProjection? = null
    private var surface: VirtualDisplay? = null
    @Volatile private var reader: ImageReader? = null
    private var encoder: ScreenEncoder? = null
    private var callback: MediaProjection.Callback? = null

    private fun callbackFor(active: MediaProjection) =
        object : MediaProjection.Callback() {
            override fun onStop() {
                if (projection === active) call?.stop()
            }

            override fun onCapturedContentResize(width: Int, height: Int) {
                if (projection === active && width > 0 && height > 0)
                    runCatching { resize(width, height) }.onFailure { call?.stop(failed = true) }
            }
        }

    override fun onBind(intent: Intent?) = null

    @Suppress("DEPRECATION")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == stopAction) {
            call?.stop()
            if (call == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        val owner = ScreenShare.waiting(intent?.getStringExtra("request"))
        val consent = intent?.getParcelableExtra<Intent>("consent")
        if (owner == null || consent == null || call != null) {
            if (call == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        val token = owner.attach(this)
        call = owner
        try {
            val channel = "screen-share"
            val title = localCopy("You are sharing your screen")
            getSystemService(NotificationManager::class.java)
                .createNotificationChannel(
                    NotificationChannel(channel, title, NotificationManager.IMPORTANCE_LOW)
                )
            val stop =
                PendingIntent.getService(
                    this,
                    0,
                    Intent(this, ProjectionService::class.java).setAction(stopAction),
                    PendingIntent.FLAG_IMMUTABLE,
                )
            val notice =
                Notification.Builder(this, channel)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .addAction(
                        Notification.Action.Builder(null, localCopy("Stop sharing"), stop).build()
                    )
                    .build()
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(43, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
            else startForeground(43, notice)
            val manager = getSystemService(MediaProjectionManager::class.java)
            val active = checkNotNull(manager.getMediaProjection(Activity.RESULT_OK, consent))
            projection = active
            val observer = callbackFor(active)
            callback = observer
            active.registerCallback(observer, main)
            encoder = ScreenEncoder(token)
            val metrics = resources.displayMetrics
            resize(metrics.widthPixels, metrics.heightPixels)
        } catch (_: RuntimeException) {
            owner.stop(failed = true)
        }
        return START_NOT_STICKY
    }

    private fun resize(width: Int, height: Int) {
        val scale = minOf(1.0, 1280.0 / maxOf(width, height))
        val w = maxOf(2, (width * scale).toInt() / 2 * 2)
        val h = maxOf(2, (height * scale).toInt() / 2 * 2)
        if (reader?.width == w && reader?.height == h) return
        val dpi = resources.configuration.densityDpi
        val frames = checkNotNull(encoder)
        val old = reader
        // acquireLatestImage needs two free slots in addition to the one
        // latest sample the capture worker can hold across a slow decode.
        val next = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3)
        reader = next
        old?.setOnImageAvailableListener(null, null)
        if (old != null) frames.handler.post { frames.retire(old) }
        next.setOnImageAvailableListener({ source -> sendFrame(source, frames, receive = true) }, frames.handler)
        val display = surface
        if (display == null)
            surface =
                checkNotNull(
                    projection?.createVirtualDisplay(
                        "Corona",
                        w,
                        h,
                        dpi,
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                        next.surface,
                        null,
                        main,
                    )
                )
        else {
            display.resize(w, h, dpi)
            display.surface = next.surface
        }
    }

    // ACKs arrive on the UI thread, possibly after the reader was rotated.
    // Wake the current reader only if it still belongs to this grant.
    private fun resumeFrames(frames: ScreenEncoder) {
        val source = reader ?: return
        if (encoder === frames) frames.handler.post { sendFrame(source, frames) }
    }

    private fun sendFrame(source: ImageReader, frames: ScreenEncoder, receive: Boolean = false) {
        if (reader !== source) return
        try {
            if (receive) frames.mailbox.replace(source.acquireLatestImage() ?: return)
            val image = frames.mailbox.take(
                SystemClock.elapsedRealtimeNanos(),
                frames.slot.busy,
                { task, delay -> check(frames.handler.postDelayed(task, delay)) },
                { sendFrame(source, frames) },
            ) ?: return
            val frame =
                image.use {
                    check(it.width == source.width && it.height == source.height)
                    frames.copy(it)
                }
            if (reader !== source) return
            frames.slot.submit { number ->
                val script = frames.encode(frame, number)
                if (reader !== source) return@submit false
                main.post {
                    val owner = call
                    if (owner == null || reader !== source) {
                        if (frames.slot.release(number)) resumeFrames(frames)
                        return@post
                    }
                    owner.frame(number, script) { ok ->
                        val delivered =
                            frames.slot.complete(number, ok, encoder?.slot) { owner.stop(failed = true) }
                        if (delivered) resumeFrames(frames)
                    }
                }
            }
        } catch (_: Exception) {
            // ImageReader may be retired during a callback. A stream write
            // failure only ends the grant if this is still the active reader.
            main.post { if (reader === source) call?.stop(failed = true) }
        }
    }

    fun finishProjection() {
        call = null
        val active = projection
        projection = null
        val source = reader
        reader = null
        callback?.let { active?.unregisterCallback(it) }
        callback = null
        active?.stop()
        surface?.release()
        surface = null
        source?.setOnImageAvailableListener(null, null)
        encoder?.close(source)
        encoder = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        call?.stop()
        super.onDestroy()
    }
}
