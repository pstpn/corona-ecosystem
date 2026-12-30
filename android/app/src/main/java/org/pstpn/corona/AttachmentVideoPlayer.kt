package org.pstpn.corona

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.view.Surface
import androidx.compose.runtime.*
import java.io.File
import java.io.IOException
import kotlinx.coroutines.*

internal class VideoAttachment(
    private val service: Service,
    private val space: Long,
    private val version: Long,
    val id: Long?,
    private val size: Long,
    private val created: Long,
    val post: Long?,
    private val draft: PreparedFile?,
) {
    fun available(hub: Hub): Boolean {
        if (service !== hub.service || space != hub.space.id || !hub.foreground ||
            !hub.navigation.permitsSend(version) || hub.alerts.incoming != null || hub.callTarget != null ||
            hub.searching || hub.cinemaVisible || hub.problem.isNotEmpty()) return false
        if (draft != null) return hub.attachment?.step == AttachmentStep.Review
        if (hub.attachment != null || hub.files.none {
                it.id == id && it.optLong("size") == size && it.optLong("created") == created &&
                    videoAttachment(it.text("mime"), it.name)
            }) return false
        return if (post != null) hub.chatActive && hub.history.message(post)?.optLong("file") == id
        else hub.screen == "file" && hub.selected.id == id
    }

    suspend fun open(cache: File, use: suspend (File) -> Unit) {
        if (draft != null) {
            withContext(Dispatchers.IO) {
                check(draft.file.length() == draft.size)
                use(draft.file)
            }
        } else withPrivateVideo(cache, { service.downloadVideo(space, requireNotNull(id), size, it) }, use)
    }
}

// One session owns the private file and decoder until it is stopped.
// Only the rendering surface changes when expanding or returning to chat.
internal class AttachmentVideoPlayer(
    private val context: Context,
    private val hub: Hub,
    private val scope: CoroutineScope,
    val source: VideoAttachment,
) {
    var loading by mutableStateOf(false)
        private set
    var playing by mutableStateOf(false)
        private set
    var ready by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    var expanded by mutableStateOf(false)
        private set
    var duration by mutableIntStateOf(0)
        private set
    var position by mutableIntStateOf(0)
        private set
    var tracks by mutableStateOf<VideoTracks?>(null)
        private set
    var localFile: File? = null
        private set

    private var generation: Any? = null
    private var job: Job? = null
    private var clock: Job? = null
    private var player: MediaPlayer? = null
    private var output: Surface? = null
    private var failure: CompletableDeferred<Unit>? = null
    private var playOnReady = false
    private var seeking = false
    private var focused = false
    private val manager by lazy { context.getSystemService(AudioManager::class.java) }
    private val attributes by lazy {
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build()
    }
    private val focus by lazy {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(attributes)
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener { change -> if (change < 0) pause() }
            .build()
    }

    fun toggle(notes: VoiceNotes) {
        if (!source.available(hub)) return stop()
        when {
            loading -> notes.releaseVideo(this)
            playing -> pause()
            ready -> start()
            else -> open(notes, play = true)
        }
    }

    fun fullScreen(notes: VoiceNotes, show: Boolean) {
        if (!show) {
            expanded = false
            return
        }
        if (!source.available(hub)) return
        if (!ready && !loading) open(notes, play = false)
        expanded = true
    }

    fun surface(value: Surface) {
        output = value
        runCatching {
            player?.setSurface(value)
            if (ready && playOnReady) start()
            else if (ready && !playing && !seeking) seek(position)
        }.onFailure { failure?.completeExceptionally(it) }
    }

    fun detach(value: Surface) {
        if (output === value) {
            output = null
            runCatching { player?.setSurface(null) }
        }
        value.release()
    }

    private fun open(notes: VoiceNotes, play: Boolean) {
        notes.activateVideo(this)
        val token = Any()
        generation = token
        playOnReady = play
        failed = false
        loading = true
        job = scope.launch {
            try {
                source.open(context.cacheDir) { file ->
                    val info = inspectVideo(file)
                    withContext(Dispatchers.Main.immediate) { prepare(token, file, info) }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (generation === token) {
                    failed = true
                    expanded = false
                }
            } finally {
                if (generation === token) clear()
            }
        }
    }

    private suspend fun prepare(token: Any, file: File, info: VideoTracks) {
        if (generation !== token || !source.available(hub)) return
        val movie = MediaPlayer()
        val prepared = CompletableDeferred<Unit>()
        val broken = CompletableDeferred<Unit>()
        try {
            movie.setAudioAttributes(attributes)
            withContext(Dispatchers.IO) { file.inputStream().use { movie.setDataSource(it.fd) } }
            if (generation !== token || !source.available(hub)) return
            player = movie
            failure = broken
            tracks = info
            localFile = file
            movie.setSurface(output)
            movie.setOnErrorListener { _, _, _ ->
                val error = IOException()
                prepared.completeExceptionally(error)
                broken.completeExceptionally(error)
                true
            }
            movie.setOnPreparedListener { prepared.complete(Unit) }
            movie.setOnSeekCompleteListener {
                if (player === it) {
                    seeking = false
                    position = runCatching { it.currentPosition }.getOrDefault(position).coerceIn(0, duration)
                }
            }
            movie.setOnCompletionListener {
                if (player === it) {
                    pause()
                    position = duration
                }
            }
            movie.prepareAsync()
            withTimeoutOrNull(15_000L) { prepared.await() } ?: throw IOException()
            if (generation !== token || !source.available(hub)) return
            duration = movie.duration.also { require(it > 0) }
            ready = true
            loading = false
            if (playOnReady) start() else if (output != null) seek(0)
            broken.await()
        } finally {
            if (player === movie) clear()
            withContext(NonCancellable + Dispatchers.IO) { movie.release() }
        }
    }

    private fun start() {
        val movie = player ?: return
        if (!source.available(hub)) return stop()
        playOnReady = true
        if (!ready || output == null) return
        runCatching {
            if (tracks?.audio != null) {
                check(manager.mode == AudioManager.MODE_NORMAL)
                check(manager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
                focused = true
            }
            movie.start()
            playing = true
            playOnReady = false
            clock?.cancel()
            clock = scope.launch {
                while (playing && player === movie) {
                    if (!seeking) {
                        val ms = runCatching { movie.currentPosition }.getOrNull()
                        if (ms == null) {
                            failure?.completeExceptionally(IOException())
                            break
                        }
                        position = ms.coerceIn(0, duration)
                    }
                    delay(80L)
                }
            }
        }.onFailure { failure?.completeExceptionally(it) }
    }

    fun pause() {
        playOnReady = false
        clock?.cancel()
        clock = null
        val movie = player
        if (playing && movie != null) runCatching {
            if (movie.isPlaying) movie.pause()
            if (!seeking) position = movie.currentPosition.coerceIn(0, duration)
        }
        playing = false
        if (focused) manager.abandonAudioFocusRequest(focus)
        focused = false
    }

    fun seek(ms: Int) {
        val movie = player ?: return
        if (!ready || !source.available(hub)) return
        position = ms.coerceIn(0, duration)
        seeking = true
        runCatching { movie.seekTo(position.toLong(), MediaPlayer.SEEK_CLOSEST) }
            .onFailure { failure?.completeExceptionally(it) }
    }

    private fun clear() {
        pause()
        ready = false
        loading = false
        position = 0
        seeking = false
        player = null
        localFile = null
        failure = null
    }

    fun stop() {
        generation = null
        expanded = false
        job?.cancel()
        job = null
        clear()
    }
}
