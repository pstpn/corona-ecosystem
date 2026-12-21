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
import android.webkit.WebView
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

// Only the foreground call may ask for a new grant. A delayed picker result
// cannot be reused by a later call, even if its JavaScript token is identical.
internal class ScreenShare(private val web: () -> WebView?) {
    private var request = ""
    private var acknowledge: (() -> Unit)? = null
    private val handler = Handler(Looper.getMainLooper())
    private val timeout = Runnable { if (acknowledge != null) stop(failed = true) }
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

    fun attach(owner: ProjectionService) {
        pending = null
        service = owner
    }

    fun frame(jpeg: String, done: () -> Unit) {
        val view = web()
        if (token == 0 || view == null) {
            done()
            return
        }
        // Only one JPEG may be in flight. Drop intervening frames on a busy WebView.
        val id = token
        acknowledge = done
        handler.postDelayed(timeout, 5000)
        val script =
            "window.screenFrame($id,'$jpeg').then(ok=>CoronaAndroid.displayResult($id,ok),()=>CoronaAndroid.displayResult($id,false))"
        view.evaluateJavascript(script, null)
    }

    fun complete(id: Int, ok: Boolean) {
        if (token != id || id == 0) return
        handler.removeCallbacks(timeout)
        val done = acknowledge ?: return
        acknowledge = null
        if (ok) done() else stop(id, true)
    }

    fun stop(id: Int = token, failed: Boolean = false) {
        if (id != token || id == 0) return
        token = 0
        handler.removeCallbacks(timeout)
        acknowledge = null
        if (pending === this) pending = null
        val owner = service
        service = null
        owner?.finishProjection()
        web()?.evaluateJavascript("window.screenEnded?.($id,$failed)", null)
    }

    companion object {
        private var pending: ScreenShare? = null

        fun waiting(id: String?): ScreenShare? = pending?.takeIf {
            it.request == id && it.token != 0
        }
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
    private var reader: ImageReader? = null
    private var worker: HandlerThread? = null
    private val busy = AtomicBoolean(false)
    private var previous = 0L
    private var bitmap: Bitmap? = null
    private val bytes = ByteArrayOutputStream()
    private val callback =
        object : MediaProjection.Callback() {
            override fun onStop() {
                call?.stop()
            }

            override fun onCapturedContentResize(width: Int, height: Int) {
                if (projection != null && width > 0 && height > 0)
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
        owner.attach(this)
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
            projection = checkNotNull(manager.getMediaProjection(Activity.RESULT_OK, consent))
            projection?.registerCallback(callback, main)
            worker = HandlerThread("Presentation").also { it.start() }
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
        val handler = Handler(checkNotNull(worker).looper)
        val old = reader
        val next = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
        reader = next
        next.setOnImageAvailableListener(
            { source ->
                try {
                    source.acquireLatestImage()?.use { sendFrame(it) }
                } catch (_: RuntimeException) {
                    main.post { if (reader === source) call?.stop(failed = true) }
                }
            },
            handler,
        )
        old?.setOnImageAvailableListener(null, null)
        if (old != null) handler.post { old.close() }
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

    private fun sendFrame(image: Image) {
        val now = SystemClock.elapsedRealtime()
        if (now - previous < 83 || !busy.compareAndSet(false, true)) return
        previous = now
        val plane = image.planes.first()
        val padded = plane.rowStride / plane.pixelStride
        val buffer =
            bitmap?.takeIf { it.width == padded && it.height == image.height }
                ?: Bitmap.createBitmap(padded, image.height, Bitmap.Config.ARGB_8888).also {
                    bitmap = it
                }
        buffer.copyPixelsFromBuffer(plane.buffer)
        val frame =
            if (padded == image.width) buffer
            else Bitmap.createBitmap(buffer, 0, 0, image.width, image.height)
        bytes.reset()
        frame.compress(Bitmap.CompressFormat.JPEG, 76, bytes)
        if (frame !== buffer) frame.recycle()
        val jpeg = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
        main.post { call?.frame(jpeg) { busy.set(false) } }
    }

    fun finishProjection() {
        call = null
        projection?.unregisterCallback(callback)
        projection?.stop()
        projection = null
        surface?.release()
        surface = null
        val source = reader
        reader = null
        source?.setOnImageAvailableListener(null, null)
        worker?.let { thread ->
            Handler(thread.looper).post {
                source?.close()
                bitmap?.recycle()
                bitmap = null
            }
            thread.quitSafely()
        }
        worker = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        call?.stop()
        super.onDestroy()
    }
}
