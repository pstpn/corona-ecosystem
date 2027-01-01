package org.pstpn.corona

import android.content.Context
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CoroutineScope

private val audioSuffixes = setOf("mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "weba", "flac", "aif", "aiff")

internal fun audioAttachment(mime: String, name: String): Boolean {
    val type = mime.substringBefore(';').trim().lowercase()
    val suffix = name.substringAfterLast('.', "").lowercase()
    if (type.startsWith("image/")) return false
    // Older providers use the container MIME for these audio-only formats.
    if (type.startsWith("video/"))
        return type == "video/mp4" && suffix == "m4a" || type == "video/webm" && suffix == "weba"
    return type.startsWith("audio/") || suffix in audioSuffixes
}

internal fun recordingTitle(name: String): String =
    if (name.substringAfterLast('.', "").lowercase() in audioSuffixes)
        name.substringBeforeLast('.').ifBlank { name }
    else name

internal fun recordingFormat(name: String): String? =
    name.substringAfterLast('.', "").lowercase().takeIf { it in audioSuffixes }?.uppercase()

// Android decoders can seek in the already authorized bytes. No temporary
// file, external player, second URL or redirected request is involved.
internal class RecordingSource(private val sample: ByteArray) : MediaDataSource() {
    override fun getSize() = sample.size.toLong()

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        if (position < 0 || position >= sample.size) return -1
        val start = position.toInt()
        val count = minOf(sample.size - start, size)
        sample.copyInto(buffer, offset, start, start + count)
        return count
    }

    override fun close() {}
}

internal fun recordingDuration(data: ByteArray): Double =
    runCatching {
        val metadata = MediaMetadataRetriever()
        try {
            metadata.setDataSource(RecordingSource(data))
            val duration = metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
            (duration?.toLongOrNull() ?: 0L) / 1000.0
        } finally {
            metadata.release()
        }
    }.getOrDefault(0.0)

internal sealed interface Transcript {
    data class Pending(val status: String, val percent: Int = 0) : Transcript
    class Result(
        val text: String,
        val language: String,
        val hint: String,
    ) : Transcript {
        val appeared = android.os.SystemClock.uptimeMillis()
    }
    data class Problem(val code: String) : Transcript {
        val message get() = localCopy(
            when (code) {
                "unsupported" -> "This device cannot run offline transcription."
                "network" -> "Speech pack unavailable. Check your connection."
                "checksum" -> "The speech pack failed verification."
                "storage" -> "Couldn’t save the pack. Check free space on this device."
                "silent" -> "No speech detected."
                "no-audio" -> "No audio track in this video."
                "format" -> "This audio format cannot be decoded."
                "long" -> "Choose a recording up to 10 minutes long."
                "file" -> "Couldn’t load the recording."
                else -> "Couldn’t transcribe this recording."
            }
        )
    }
}

internal val LocalVoiceNotes = staticCompositionLocalOf<VoiceNotes> { error("Missing recording controls") }

@Composable
internal fun rememberVoiceNotes(hub: Hub): VoiceNotes {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val setup = retain(hub.service, hub.channel, hub.tab) { mutableStateOf<VoiceNotes.Request?>(null) }
    val notes = remember(context, hub, hub.service, hub.channel, hub.tab, scope, setup) {
        VoiceNotes(context, hub, scope, setup)
    }
    DisposableEffect(notes) { onDispose { notes.close(keepSetup = true) } }
    SideEffect(notes, hub.foreground) {
        if (!hub.foreground && notes.setup == null) notes.close()
    }
    SideEffect(notes, hub.snapshot, hub.screen, hub.callTarget, hub.alerts.incoming, hub.foreground, hub.problem,
        hub.searching, hub.cinemaVisible, hub.attachment, hub.attachment?.step, hub.navigation.addressVersion) {
        notes.validate()
    }
    return notes
}

internal class VoiceNotes(
    private val context: Context,
    private val hub: Hub,
    scope: CoroutineScope,
    setupState: MutableState<Request?>,
) {
    // Keep the installed model warm for the clip that opened settings.
    val engine = SpeechEngine(context, scope)
    private val saved = mutableMapOf<Long, Transcript.Result>()
    private var processing: Request? = null
    var setup by setupState
        private set
    val visible = mutableStateMapOf<Long, Transcript>()
    private var video by mutableStateOf<AttachmentVideoPlayer?>(null)
    val coversChat get() = setup != null || video?.expanded == true
    val audio = RecordingPlayer(context, hub, scope, ::stopVideo)

    fun activateVideo(next: AttachmentVideoPlayer) {
        if (video !== next) stopVideo()
        audio.stop()
        video = next
    }

    private fun stopVideo() {
        video?.stop()
        video = null
    }

    fun stopPlayback() {
        stopVideo()
        audio.stop()
    }

    fun releaseVideo(owner: AttachmentVideoPlayer) {
        if (video === owner) stopVideo()
    }

    fun validate() {
        audio.validate()
        if (video?.source?.available(hub) == false) stopVideo()
        val work = processing ?: return
        if (work.video && (!hub.chatActive || !work.matches(hub))) {
            engine.cancel()
            visible.remove(work.id)
            processing = null
        }
    }

    fun result(id: Long) = visible[id] as? Transcript.Result ?: saved[id]

    class Request(hub: Hub, val post: Long, file: Obj, val hint: String) {
        val client = hub.client
        val channel = hub.channel
        val id = file.id
        val size = file.optLong("size")
        val space = hub.space.id
        val video = videoAttachment(file.text("mime"), file.name)
        val version = hub.navigation.addressVersion
        private val created = file.optLong("created")

        fun matches(hub: Hub): Boolean =
            hub.service === client && hub.channel == channel && hub.navigation.permitsSend(version) &&
                hub.history.message(post)?.optLong("file") == id &&
                hub.files.any {
                    it.id == id && it.optLong("size") == size && it.optLong("created") == created &&
                        if (video) videoAttachment(it.text("mime"), it.name) else audioAttachment(it.text("mime"), it.name)
                }
    }

    fun close(keepSetup: Boolean = false) {
        stopPlayback()
        engine.close()
        processing = null
        if (!keepSetup) setup = null
        saved.clear()
        visible.clear()
    }

    fun prune() {
        setup?.let { if (!it.matches(hub)) dismiss(it) }
        if (processing?.matches(hub) == false) {
            engine.cancel()
            processing?.let { visible.remove(it.id) }
            processing = null
        }
        if (hub.tab != Destination.Chat) return
        val playing = audio.current?.id
        if (saved.isEmpty() && visible.isEmpty() && playing == null) return
        val posts = hub.history.messages.mapNotNullTo(mutableSetOf()) { it.optLong("file").takeIf { id -> id > 0 } }
        val present = hub.files.mapNotNullTo(mutableSetOf()) { it.id.takeIf(posts::contains) }
        if (playing != null && playing !in present) audio.stop()
        saved.keys.retainAll(present)
        visible.keys.retainAll(present)
    }

    fun toggle(file: Obj, post: Long) {
        val id = file.id
        val prior = saved[id]
        when {
            processing?.id == id && visible[id] == null -> return
            processing?.id == id -> {
                engine.cancel()
                processing = null
                visible.remove(id)
            }
            visible.remove(id) != null -> Unit
            prior != null -> visible[id] = Transcript.Result(prior.text, prior.language, prior.hint)
            else -> transcribe(file, post)
        }
    }

    fun dismiss(request: Request) {
        if (setup !== request) return
        setup = null
        engine.cancel()
    }

    fun resume(request: Request) {
        if (setup !== request) return
        setup = null
        if (hub.chatActive && request.matches(hub)) start(request)
    }

    fun transcribe(file: Obj, post: Long, hint: String = "auto") {
        if (!hub.chatActive || setup != null) return
        start(Request(hub, post, file, hint))
    }

    private fun start(request: Request) {
        val id = request.id
        val hint = request.hint
        val path = hub.path + "/files/" + id + "?preview=1"
        processing?.let { visible.remove(it.id) }
        processing = request
        if (request.video) {
            val loaded = video?.takeIf { it.source.id == id }
            val issue = loaded?.tracks?.let { videoSpeechIssue(it.audio, loaded.duration) }
            if (issue != null) {
                engine.cancel()
                visible[id] = Transcript.Problem(issue)
                processing = null
                return
            }
            visible[id] = Transcript.Pending("Loading audio…")
        }
        // A missing pack is reported before "reading". Leave the bubble
        // untouched until we know the recording can be transcribed.
        engine.run(SpeechEngine.Operation.TRANSCRIBE, hint, {
            check(request.matches(hub))
            if (!request.video) request.client.recording(path, request.size)
            else {
                val local = video?.takeIf { it.source.id == id }?.localFile
                if (local != null) videoSpeech(local)
                else withPrivateVideo(
                    context.cacheDir,
                    write = { request.client.downloadVideo(request.space, id, request.size, it) },
                    use = ::videoSpeech,
                )
            }
        }) { event ->
            if (processing !== request) return@run
            if (hub.service !== request.client || hub.channel != request.channel ||
                hub.navigation.addressVersion != request.version) {
                close()
                return@run
            }
            if (request.video && (!hub.chatActive || !request.matches(hub))) {
                engine.cancel()
                visible.remove(id)
                processing = null
                return@run
            }
            when (event.type) {
                "reading" -> visible[id] = Transcript.Pending("Loading audio…")
                "recognizing" -> visible[id] = Transcript.Pending("Transcribing…", event.percent)
                "result" -> {
                    processing = null
                    val result = Transcript.Result(event.text, event.language, hint)
                    saved[id] = result
                    visible[id] = result
                }
                "error" -> {
                    processing = null
                    if (event.code == "setup") {
                        visible.remove(id)
                        if (hub.chatActive && request.matches(hub)) {
                            stopVideo()
                            audio.stop()
                            setup = request
                        }
                    } else visible[id] = Transcript.Problem(event.code)
                }
            }
        }
    }
}
