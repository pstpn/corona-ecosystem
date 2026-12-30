package org.pstpn.corona

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import androidx.compose.runtime.*
import kotlinx.coroutines.delay

// The preview is local and never starts until the listener taps Play.
// A call, a focus loss or leaving settings always requires a fresh tap.
internal class SpeechExample(
    private val context: Context,
    private val hub: Hub,
    private val russian: Boolean,
) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setWillPauseWhenDucked(true)
        .setOnAudioFocusChangeListener { change -> if (change < 0) stop() }
        .build()
    private var player: MediaPlayer? = null
    private var preparing = false
    var playing by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    var progress by mutableFloatStateOf(0f)
        private set

    val allowed get() = hub.foreground && hub.callTarget == null && hub.alerts.incoming == null

    // Peak amplitude per 50 ms of the bundled audio. The canvas reads this
    // envelope against the media clock without microphone or recorder access.
    private val peaks = if (russian) intArrayOf(
        7, 49, 71, 22, 38, 100, 94, 86, 36, 79, 73, 66, 54, 55, 94, 83,
        39, 61, 59, 89, 92, 90, 54, 47, 15, 1, 1, 2, 1, 1, 0,
    ) else intArrayOf(
        14, 100, 95, 61, 88, 90, 81, 58, 66, 67, 81, 93, 76, 79, 46, 28, 2, 1, 0, 0, 0, 0, 0,
    )
    private var peak = 0f

    fun level() = peak

    suspend fun track() {
        while (playing) {
            val current = player ?: return
            runCatching {
                val ms = current.currentPosition
                progress = (ms.toFloat() / current.duration.coerceAtLeast(1)).coerceIn(0f, 1f)
                peak = if (ms / 50 in peaks.indices) peaks[ms / 50] * .01f else 0f
            }.onFailure {
                stop()
                failed = true
                return
            }
            delay(40)
        }
    }

    fun stop() {
        val old = player
        player = null
        preparing = false
        playing = false
        progress = 0f
        peak = 0f
        old?.release()
        if (old != null) audio.abandonAudioFocusRequest(focus)
    }

    fun toggle() {
        if (!allowed) return
        if (preparing) return stop()
        failed = false
        runCatching {
            val current = player
            if (playing) {
                current?.pause()
                playing = false
                peak = 0f
                audio.abandonAudioFocusRequest(focus)
            } else if (current != null) {
                start(current)
            } else {
                val next = MediaPlayer()
                player = next
                preparing = true
                next.setAudioAttributes(attributes)
                next.setOnErrorListener { source, _, _ ->
                    if (source === player) {
                        stop()
                        failed = true
                    }
                    true
                }
                next.setOnCompletionListener { if (it === player) stop() }
                next.setOnPreparedListener { if (it === player) start(it) }
                val name = if (russian) "sample-ru.mp3" else "sample-en.mp3"
                context.assets.openFd(name).use { next.setDataSource(it) }
                next.prepareAsync()
            }
        }.onFailure {
            stop()
            failed = true
        }
    }

    private fun start(current: MediaPlayer) {
        preparing = false
        if (!allowed) return stop()
        runCatching {
            check(audio.mode == AudioManager.MODE_NORMAL)
            check(audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
            current.start()
            playing = true
        }.onFailure {
            stop()
            failed = true
        }
    }
}
