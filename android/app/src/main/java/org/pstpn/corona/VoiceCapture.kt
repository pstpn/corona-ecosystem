package org.pstpn.corona

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.*
import android.os.Build
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.*

internal const val voiceLimitMillis = 600_000
private const val noMicrophone = "Microphone unavailable. Check access and try again."
private const val busyMicrophone = "Finish the call before recording."
private const val emptyVoice = "No sound recorded. Try again."
private const val captureFailed = "Recording failed. Try again."

internal enum class VoicePhase { Idle, Permission, Armed, Preparing, Recording, Finishing }

// Each explicit start has a unique owner. Late permission, codec and timer
// callbacks cannot resume a discarded take or stop the next one.
internal class VoiceCaptureState {
    class Attempt {
        val stop = CompletableDeferred<Boolean>()
        var disconnect: (() -> Unit)? = null
    }

    var current by mutableStateOf<Attempt?>(null)
        private set
    var phase by mutableStateOf(VoicePhase.Idle)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var elapsed by mutableIntStateOf(0)
        private set

    fun request(granted: Boolean): Attempt? {
        if (phase != VoicePhase.Idle) return null
        problem = null
        elapsed = 0
        phase = if (granted) VoicePhase.Armed else VoicePhase.Permission
        return Attempt().also { current = it }
    }

    fun permission(owner: Attempt, granted: Boolean) {
        if (current !== owner || phase != VoicePhase.Permission) return
        if (granted) phase = VoicePhase.Armed else reset(noMicrophone)
    }

    fun prepare(owner: Attempt): Boolean {
        if (current !== owner || phase != VoicePhase.Armed) return false
        phase = VoicePhase.Preparing
        return true
    }

    fun started(owner: Attempt, disconnect: () -> Unit): Boolean {
        if (current !== owner || phase != VoicePhase.Preparing) return false
        owner.disconnect = disconnect
        phase = VoicePhase.Recording
        return true
    }

    fun update(owner: Attempt, time: Long) {
        if (current !== owner || phase != VoicePhase.Recording) return
        elapsed = time.coerceIn(0L, voiceLimitMillis.toLong()).toInt()
        // Leave headroom for the last AAC frame. The native recorder also
        // enforces the hard limit if the UI thread misses a tick.
        if (elapsed >= voiceLimitMillis - 250) finish(owner)
    }

    fun finish(owner: Attempt, automatic: Boolean = false) {
        if (current !== owner || phase != VoicePhase.Recording) return
        phase = VoicePhase.Finishing
        owner.stop.complete(automatic)
    }

    fun reset(error: String? = null) {
        val old = current
        current = null
        old?.disconnect?.invoke()
        old?.stop?.cancel()
        phase = VoicePhase.Idle
        elapsed = 0
        problem = error
    }
}

internal fun voiceTakeIssue(peak: Int, durationUs: Long, channels: Int, aac: Boolean, size: Long): String? = when {
    peak <= 0 || durationUs <= 0L || size <= 0L -> emptyVoice
    channels != 1 || !aac || durationUs > voiceLimitMillis * 1_000L || size > attachmentLimit -> captureFailed
    else -> null
}

private fun verifyTake(file: File, peak: Int): String? {
    if (peak <= 0 || file.length() == 0L) return emptyVoice
    val reader = MediaExtractor()
    try {
        file.inputStream().use { reader.setDataSource(it.fd) }
        if (reader.trackCount != 1) return captureFailed
        val format = reader.getTrackFormat(0)
        return voiceTakeIssue(
            peak, format.getLong(MediaFormat.KEY_DURATION), format.getInteger(MediaFormat.KEY_CHANNEL_COUNT),
            format.getString(MediaFormat.KEY_MIME) == MediaFormat.MIMETYPE_AUDIO_AAC, file.length(),
        )
    } finally {
        reader.release()
    }
}

@Suppress("DEPRECATION")
private fun microphone(context: Context) =
    if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()

private suspend fun captureVoice(
    context: Context,
    store: AttachmentStore,
    state: VoiceCaptureState,
    owner: VoiceCaptureState.Attempt,
    allowed: () -> Boolean,
    review: (AttachmentPreview) -> Boolean,
) = coroutineScope {
    if (!state.prepare(owner)) return@coroutineScope
    val manager = context.getSystemService(AudioManager::class.java)
    val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener { change ->
            if (change < 0 && state.current === owner) state.reset(busyMicrophone)
        }.build()
    var focused = false
    var file: File? = null
    var handedOff = false
    var recorder: MediaRecorder? = null
    val closed = AtomicBoolean()
    fun release() {
        if (closed.compareAndSet(false, true)) runCatching { recorder?.release() }
    }
    try {
        if (!allowed() || manager.mode != AudioManager.MODE_NORMAL) {
            state.reset(busyMicrophone)
            return@coroutineScope
        }
        focused = manager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (!focused) {
            state.reset(noMicrophone)
            return@coroutineScope
        }
        val input = microphone(context)
        recorder = input
        input.setOnErrorListener { _, _, _ ->
            if (state.current === owner && state.phase == VoicePhase.Recording) state.reset(captureFailed)
        }
        input.setOnInfoListener { _, info, _ ->
            if (info == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED)
                state.finish(owner, automatic = true)
        }
        withContext(Dispatchers.IO) {
            val take = store.newTake()
            file = take
            store.openTake(take).use { output ->
                input.setAudioSource(MediaRecorder.AudioSource.MIC)
                input.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                input.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                input.setAudioChannels(1)
                input.setAudioSamplingRate(44_100)
                input.setAudioEncodingBitRate(64_000)
                input.setMaxDuration(voiceLimitMillis)
                input.setOutputFile(output.fd)
                input.prepare()
            }
        }
        ensureActive()
        if (state.current !== owner || !allowed() || manager.mode != AudioManager.MODE_NORMAL) {
            if (state.current === owner) state.reset(busyMicrophone)
            return@coroutineScope
        }
        input.start()
        if (!state.started(owner, ::release)) return@coroutineScope
        val start = SystemClock.elapsedRealtime()
        var peak = input.maxAmplitude
        val ticker = launch {
            while (state.current === owner && state.phase == VoicePhase.Recording) {
                delay(125)
                if (state.current !== owner || state.phase != VoicePhase.Recording) break
                if (!allowed() || manager.mode != AudioManager.MODE_NORMAL) {
                    state.reset(busyMicrophone)
                    break
                }
                peak = maxOf(peak, runCatching { input.maxAmplitude }.getOrDefault(0))
                state.update(owner, SystemClock.elapsedRealtime() - start)
            }
        }
        val automatic = owner.stop.await()
        ticker.cancel()
        if (state.current !== owner) return@coroutineScope
        peak = maxOf(peak, runCatching { input.maxAmplitude }.getOrDefault(0))
        owner.disconnect = null
        val stopped = withContext(NonCancellable + Dispatchers.IO) {
            try {
                runCatching { input.stop() }.isSuccess || automatic
            } finally {
                release()
            }
        }
        ensureActive()
        if (!stopped) {
            if (state.current === owner) state.reset(if (peak == 0) emptyVoice else captureFailed)
            return@coroutineScope
        }
        val take = requireNotNull(file)
        val issue = withContext(Dispatchers.IO) { verifyTake(take, peak) }
        if (state.current !== owner) return@coroutineScope
        if (issue != null || !allowed()) {
            state.reset(issue ?: captureFailed)
            return@coroutineScope
        }
        val preview = withContext(Dispatchers.IO) { store.recorded(take) }
        if (state.current === owner && allowed()) handedOff = review(preview)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: SecurityException) {
        if (state.current === owner) state.reset(noMicrophone)
    } catch (_: Exception) {
        if (state.current === owner) state.reset(captureFailed)
    } finally {
        owner.disconnect = null
        release()
        if (focused) manager.abandonAudioFocusRequest(focus)
        if (!handedOff) withContext(NonCancellable + Dispatchers.IO) { file?.let(store::discardTake) }
    }
}

@Composable
internal fun VoiceCapturePane(
    hub: Hub,
    choice: AttachmentChoice,
    store: AttachmentStore,
    state: VoiceCaptureState,
    dismiss: () -> Unit,
    review: (AttachmentPreview) -> Boolean,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val media = LocalVoiceNotes.current
    var permissionOwner by remember(choice) { mutableStateOf<VoiceCaptureState.Attempt?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permissionOwner?.let { state.permission(it, granted) }
        permissionOwner = null
    }
    val calling = hub.callTarget != null || hub.alerts.incoming != null
    fun allowed() = hub.foreground && hub.matchesAttachment(choice) &&
        choice.target.source == Destination.Chat && choice.step == AttachmentStep.Voice &&
        hub.callTarget == null && hub.alerts.incoming == null &&
        lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    DisposableEffect(lifecycle, state) {
        val observer = LifecycleEventObserver { _, event ->
            val recording = state.phase == VoicePhase.Recording || state.phase == VoicePhase.Preparing ||
                state.phase == VoicePhase.Finishing
            if (event == Lifecycle.Event.ON_STOP || recording && event == Lifecycle.Event.ON_PAUSE) state.reset()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            state.reset()
        }
    }
    SideEffect(calling) { if (calling) state.reset(busyMicrophone) }
    val owner = state.current?.takeIf { state.phase != VoicePhase.Permission && hub.foreground && !calling }
    LaunchedEffect(owner) {
        if (owner != null) captureVoice(context, store, state, owner, ::allowed, review)
    }

    fun start() {
        if (!allowed() || permissionOwner != null) return
        media.stopPlayback()
        val granted = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val attempt = state.request(granted) ?: return
        if (!granted) {
            permissionOwner = attempt
            try {
                permission.launch(Manifest.permission.RECORD_AUDIO)
            } catch (_: RuntimeException) {
                permissionOwner = null
                state.reset(noMicrophone)
            }
        }
    }
    val running = state.phase == VoicePhase.Recording
    val waiting = !running && (state.phase != VoicePhase.Idle || permissionOwner != null)
    Column(
        Modifier.fillMaxWidth().semantics { paneTitle = localCopy("Record voice message") },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 60.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            VoiceMicrophone(if (running) Rose else Sky)
            Text(
                localCopy(if (running) "Recording…" else "Voice message"), color = Snow,
                style = MaterialTheme.typography.titleMedium,
            )
            if (running) Text(
                voiceTime(state.elapsed),
                style = MaterialTheme.typography.titleMedium.copy(fontFeatureSettings = "tnum"),
                color = Rose,
            )
        }
        if (running) LinearProgressIndicator(
            progress = { state.elapsed.toFloat() / voiceLimitMillis }, modifier = Modifier.fillMaxWidth(), color = Rose,
        )
        val message = if (calling) busyMicrophone else state.problem
        if (message != null) Text(
            localCopy(message), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = Rose,
        )
        Button(
            enabled = !waiting && !calling && hub.foreground,
            onClick = {
                if (running) state.current?.let { state.finish(it) } else start()
            },
            modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
            shape = RoundedCornerShape(CoronaStyle.radius),
        ) {
            if (waiting) CircularProgressIndicator(
                Modifier.size(20.dp).semantics { contentDescription = localCopy("Loading…") },
                color = Quiet, strokeWidth = 2.dp,
            )
            else Text(localCopy(if (running) "Stop recording" else "Start recording"))
        }
        TextButton(
            onClick = { state.reset(); dismiss() },
            modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
        ) {
            Text(localCopy(if (state.current == null) "Cancel" else "Discard recording"))
        }
    }
}

@Composable
internal fun VoiceMicrophone(tint: Color) {
    Canvas(Modifier.size(24.dp)) {
        val unit = size.width / 24f
        val width = 1.8f * unit
        val stroke = Stroke(width, cap = StrokeCap.Round)
        drawRoundRect(tint, Offset(8.5f, 2.5f) * unit, Size(7f, 12f) * unit, CornerRadius(3.5f * unit), style = stroke)
        drawArc(tint, 0f, 180f, false, Offset(5f, 4f) * unit, Size(14f, 14f) * unit, style = stroke)
        drawLine(tint, Offset(12f, 18f) * unit, Offset(12f, 21.5f) * unit, width, StrokeCap.Round)
        drawLine(tint, Offset(9f, 21.5f) * unit, Offset(15f, 21.5f) * unit, width, StrokeCap.Round)
    }
}
