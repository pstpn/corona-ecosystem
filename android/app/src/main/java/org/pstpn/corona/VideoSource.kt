package org.pstpn.corona

import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.os.Build
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response

internal fun videoAttachment(mime: String, name: String): Boolean {
    if (audioAttachment(mime, name)) return false
    return when (mime.substringBefore(';').trim().lowercase()) {
        "video/mp4", "video/webm", "video/quicktime", "video/x-m4v", "video/3gpp", "video/x-matroska" -> true
        "", "application/octet-stream" -> when (name.substringAfterLast('.', "").lowercase()) {
            "mp4", "m4v", "mov", "webm", "mkv", "3gp" -> true
            else -> false
        }
        else -> false
    }
}

// Unsupported video containers still belong in the Drive filter and keep
// their usual authenticated save/share actions.
internal fun videoInLibrary(mime: String, name: String): Boolean =
    if (mime.trim().startsWith("video/", ignoreCase = true)) !audioAttachment(mime, name)
    else videoAttachment(mime, name)

internal fun videoPath(space: Long, id: Long, size: Long): String {
    require(space > 0 && id > 0 && size in 1..attachmentLimit)
    return "/spaces/$space/files/$id?preview=1"
}

// Keep response handling on the authenticated client's worker. No URL,
// credentials or cookies are ever passed to the platform decoder.
internal suspend fun Service.downloadVideo(
    space: Long,
    id: Long,
    size: Long,
    output: OutputStream,
    range: LongRange? = null,
) =
    suspendCancellableCoroutine<Unit> { continuation ->
        require(range == null || !range.isEmpty() && range.first >= 0 && range.last < size)
        val operation = playbackRequest(videoPath(space, id, size), range?.let { "bytes=${it.first}-${it.last}" })
        operation.timeout().timeout(60, TimeUnit.SECONDS)
        continuation.invokeOnCancellation { operation.cancel() }
        operation.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                continuation.resumeWith(Result.failure(e))
            }

            override fun onResponse(call: Call, response: Response) {
                continuation.resumeWith(runCatching {
                    response.use {
                        if (!videoResponseMatches(it.code, it.body.contentLength(), it.header("Content-Range"), size, range))
                            throw IOException()
                        if (it.headers.values("Content-Encoding").any { value -> !value.equals("identity", true) })
                            throw IOException()
                        val expected = if (range == null) size else range.last - range.first + 1
                        copyVideo(it.body.byteStream(), output, expected) { continuation.isActive }
                    }
                })
            }
        })
    }

internal fun videoResponseMatches(code: Int, length: Long, header: String?, total: Long, range: LongRange?): Boolean {
    if (total !in 1..attachmentLimit) return false
    if (range == null) return code == 200 && header == null && length == total
    return code == 206 && !range.isEmpty() && range.first >= 0 && range.last < total &&
        length == range.last - range.first + 1 && header == "bytes ${range.first}-${range.last}/$total"
}

internal fun copyVideo(input: InputStream, output: OutputStream, size: Long, active: () -> Boolean) {
    require(size in 1..attachmentLimit)
    var left = size
    val buffer = ByteArray(64 * 1024)
    while (true) {
        if (!active()) throw CancellationException()
        val count = input.read(buffer, 0, minOf(buffer.size.toLong(), left + 1).toInt())
        if (count < 0) break
        if (count == 0 || count > left) throw IOException()
        output.write(buffer, 0, count)
        left -= count
    }
    if (left != 0L) throw IOException()
}

// A draft already belongs to AttachmentStore. Only server copies enter this
// scope, and the same finally block handles partial reads and normal closure.
internal suspend fun <T> withPrivateVideo(
    cache: File,
    write: suspend (OutputStream) -> Unit,
    use: suspend (File) -> T,
): T = withContext(Dispatchers.IO) {
    val file = File.createTempFile("clip-", ".media", cache)
    try {
        file.outputStream().use { write(it) }
        ensureActive()
        use(file)
    } finally {
        file.delete()
    }
}

internal data class VideoTracks(
    val width: Int,
    val height: Int,
    val rotation: Int,
    val audio: Int?,
    val duration: Int = 0,
) {
    val aspect: Float
        get() = if (rotation % 180 == 0) width.toFloat() / height else height.toFloat() / width
}

internal fun inspectVideo(file: File): VideoTracks {
    require(file.length() in 1..attachmentLimit)
    val reader = MediaExtractor()
    try {
        file.inputStream().use { reader.setDataSource(it.fd) }
        var video: MediaFormat? = null
        var audio: Int? = null
        for (i in 0 until reader.trackCount) {
            val track = reader.getTrackFormat(i)
            val mime = track.getString(MediaFormat.KEY_MIME) ?: continue
            if (mime.startsWith("video/") && video == null) video = track
            if (mime.startsWith("audio/") && audio == null) audio = i
        }
        val picture = requireNotNull(video)
        val width = picture.getInteger(MediaFormat.KEY_WIDTH)
        val height = picture.getInteger(MediaFormat.KEY_HEIGHT)
        val rotation = if (picture.containsKey(MediaFormat.KEY_ROTATION)) picture.getInteger(MediaFormat.KEY_ROTATION) else 0
        require(width > 0 && height > 0 && rotation % 90 == 0)
        val duration = if (picture.containsKey(MediaFormat.KEY_DURATION))
            (picture.getLong(MediaFormat.KEY_DURATION) / 1000L).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()
        else 0
        return VideoTracks(width, height, rotation, audio, duration)
    } finally {
        reader.release()
    }
}

internal data class VideoPoster(val picture: ImageBitmap, val duration: Int)

internal fun posterRanges(size: Long): List<LongRange> {
    if (size !in 8_192..attachmentLimit) return emptyList()
    val prefix = minOf(size / 3, 256L * 1024)
    val suffix = minOf(size / 8, 48L * 1024)
    return listOf(0L until prefix, size - suffix until size)
}

// A poster may need the index at the tail of a MOV or MP4. Missing bytes
// are EOF, never an invitation for the media service to make a request.
private class PosterSource(
    private val total: Long,
    private val chunks: List<Pair<LongRange, ByteArray>>,
) : MediaDataSource() {
    override fun getSize() = total
    override fun close() {}

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        val (range, bytes) = chunks.firstOrNull { position in it.first } ?: return -1
        val start = (position - range.first).toInt()
        val count = minOf(size, bytes.size - start)
        bytes.copyInto(buffer, offset, start, start + count)
        return count
    }
}

private val posters = Semaphore(2)

internal suspend fun Service.videoPoster(space: Long, id: Long, size: Long): VideoPoster? {
    val ranges = posterRanges(size)
    if (Build.VERSION.SDK_INT < 27 || ranges.isEmpty()) return null
    return posters.withPermit {
        withContext(Dispatchers.IO) {
            val chunks = ranges.map { range ->
                val bytes = ByteArrayOutputStream()
                downloadVideo(space, id, size, bytes, range)
                range to bytes.toByteArray()
            }
            ensureActive()
            val info = MediaMetadataRetriever()
            try {
                info.setDataSource(PosterSource(size, chunks))
                fun read(key: Int) = info.extractMetadata(key)?.toIntOrNull() ?: 0
                val width = read(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
                val height = read(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
                if (width <= 0 || height <= 0) return@withContext null
                val scale = minOf(1f, 640f / maxOf(width, height))
                val picture = info.getScaledFrameAtTime(
                    0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                    (width * scale).toInt().coerceAtLeast(1), (height * scale).toInt().coerceAtLeast(1),
                ) ?: return@withContext null
                VideoPoster(picture.asImageBitmap(), read(MediaMetadataRetriever.METADATA_KEY_DURATION))
            } finally {
                info.release()
            }
        }
    }
}
