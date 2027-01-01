package org.pstpn.corona

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import androidx.compose.runtime.*
import kotlinx.coroutines.*

internal class RecordingTrack(
    val id: Long?,
    val draft: PreparedFile?,
    val version: Long,
    val inPanel: Boolean,
    playWhenReady: Boolean,
) {
    var playWhenReady by mutableStateOf(playWhenReady)
    var ready by mutableStateOf(false)
    var playing by mutableStateOf(false)
    var failed by mutableStateOf(false)
    var duration by mutableIntStateOf(0)
    var position by mutableIntStateOf(0)
    var peaks by mutableStateOf<FloatArray?>(null)
    val loading get() = !ready && !failed && playWhenReady
}

internal fun RecordingTrack?.playLabel(): String = localCopy(
    when {
        this?.loading == true -> "Cancel"
        this?.playing == true -> "Pause recording"
        else -> "Play recording"
    }
)

// One playback session for the visible workspace. The player and waveform
// decoder use the same authorized bytes or the existing, private upload file.
internal class RecordingPlayer(
    private val context: Context,
    private val hub: Hub,
    private val scope: CoroutineScope,
    private val beforePlayback: () -> Unit,
) {
    var current by mutableStateOf<RecordingTrack?>(null)
        private set
    private var player: MediaPlayer? = null
    private var loading: Job? = null
    private var waveform: Job? = null
    private var timer: Job? = null
    private val audio by lazy { context.getSystemService(AudioManager::class.java) }
    private val attributes by lazy {
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    }
    private val focus by lazy {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(attributes)
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener { change -> if (change < 0) stop() }
            .build()
    }

    val playbackAllowed get() = hub.callTarget == null && hub.alerts.incoming == null

    private fun available(track: RecordingTrack): Boolean {
        if (!hub.foreground || !playbackAllowed ||
            hub.searching || hub.cinemaVisible || !hub.navigation.permitsSend(track.version)) return false
        if (track.draft != null) return hub.attachment?.step == AttachmentStep.Review
        if (hub.attachment != null || hub.files.none { it.id == track.id }) return false
        return if (track.inPanel) hub.screen == "file" && hub.selected.id == track.id
        else hub.screen.isEmpty() || hub.screen == "post"
    }

    fun validate() {
        current?.let { if (!available(it)) stop() }
    }

    fun stop() {
        current = null
        release()
    }

    private fun release() {
        loading?.cancel()
        waveform?.cancel()
        timer?.cancel()
        loading = null
        waveform = null
        timer = null
        val old = player
        player = null
        if (old != null) {
            old.release()
            audio.abandonAudioFocusRequest(focus)
        }
    }

    private fun fail(track: RecordingTrack) {
        if (track !== current) return
        release()
        track.failed = true
        track.playing = false
        track.ready = false
    }

    fun preview(file: PreparedFile) {
        if (current?.draft !== file) open(null, file, play = false)
    }

    fun toggle(file: Obj) {
        val track = current
        if (track?.id == file.id && !track.failed) toggle(track)
        else open(file, null, play = true)
    }

    fun toggle(file: PreparedFile) {
        val track = current
        if (track?.draft === file && !track.failed) toggle(track)
        else open(null, file, play = true)
    }

    private fun toggle(track: RecordingTrack) {
        if (!available(track)) return stop()
        if (!track.ready) {
            if (track.draft == null) stop() else track.playWhenReady = !track.playWhenReady
            return
        }
        val source = player ?: return
        if (track.playing) {
            runCatching {
                source.pause()
                timer?.cancel()
                track.position = source.currentPosition
                track.playing = false
                audio.abandonAudioFocusRequest(focus)
            }.onFailure { fail(track) }
        } else play(track, source)
    }

    private fun open(file: Obj?, draft: PreparedFile?, play: Boolean) {
        val track = RecordingTrack(file?.id, draft, hub.navigation.addressVersion, hub.screen == "file", play)
        if (!available(track)) return
        if (play) beforePlayback()
        stop()
        current = track
        val service = hub.client
        val path = hub.path
        loading = scope.launch {
            try {
                val data = if (file != null) {
                    val bytes = service.recording(path + "/files/" + file.id + "?preview=1", file.optLong("size"))
                    RecordingSource(bytes)
                } else null
                if (current !== track) return@launch
                if (service !== hub.service || path != hub.path || !available(track)) {
                    stop()
                    return@launch
                }
                val next = MediaPlayer()
                player = next
                next.setAudioAttributes(attributes)
                next.setOnErrorListener { source, _, _ ->
                    if (source === player) fail(track)
                    true
                }
                next.setOnCompletionListener { source ->
                    if (source !== player) return@setOnCompletionListener
                    timer?.cancel()
                    track.position = 0
                    track.playing = false
                    audio.abandonAudioFocusRequest(focus)
                }
                next.setOnPreparedListener { source ->
                    if (source !== player) return@setOnPreparedListener
                    if (!available(track)) {
                        stop()
                        return@setOnPreparedListener
                    }
                    track.duration = source.duration.coerceAtLeast(0)
                    track.ready = true
                    if (track.playWhenReady) play(track, source)
                    if (source === player && track.duration > 0) {
                        waveform = scope.launch {
                            track.peaks =
                                if (draft != null) draft.measureAudio(track.duration) {
                                    recordingPeaks(null, draft.file, track.duration)
                                }
                                else recordingPeaks(data, null, track.duration)
                        }
                    }
                }
                if (data != null) next.setDataSource(data)
                else next.setDataSource(requireNotNull(draft).file.path)
                next.prepareAsync()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                fail(track)
            }
        }
    }

    private fun play(track: RecordingTrack, source: MediaPlayer) {
        beforePlayback()
        runCatching {
            check(audio.mode == AudioManager.MODE_NORMAL)
            check(audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
            source.start()
            track.playing = true
            timer?.cancel()
            timer = scope.launch {
                while (source === player && track.playing) {
                    track.position = runCatching { source.currentPosition }.getOrNull() ?: break
                    delay(80L)
                }
            }
        }.onFailure { fail(track) }
    }

    fun seek(track: RecordingTrack, ms: Int) {
        if (track !== current || !track.ready) return
        runCatching {
            track.position = ms.coerceIn(0, track.duration)
            player?.seekTo(track.position.toLong(), MediaPlayer.SEEK_CLOSEST)
        }.onFailure { fail(track) }
    }
}
