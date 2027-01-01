package org.pstpn.corona

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.MediaMetadataRetriever
import android.media.ThumbnailUtils
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import kotlinx.coroutines.*
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.Response

internal const val attachmentLimit = 64L * 1024 * 1024
private const val previewEdge = 960

internal class AttachmentTooLarge : IOException()

internal const val voiceFileName = "voice.m4a"

internal class PreparedFile(
    val file: File,
    val name: String,
    val size: Long,
    val voice: Boolean = false,
    audio: AudioPreview? = null,
) {
    var audio = audio
        private set
    private var analyzed = false

    // Review can be interrupted by a picker, a call or backgrounding. A
    // second presentation of the same draft must not restart the decoder.
    suspend fun measureAudio(duration: Int, read: suspend () -> FloatArray?): FloatArray? {
        if (analyzed || duration <= 0) return audio?.peaks
        analyzed = true
        if (audio == null) audio = AudioPreview.measured(duration)
        if (size > 8L * 1024 * 1024 || duration > voiceLimitMillis) return audio?.peaks
        val result =
            try {
                withContext(Dispatchers.Default) {
                    val peaks = read() ?: return@withContext null
                    val compact = AudioPreview.measured(duration, peaks) ?: return@withContext null
                    if (compact.waveform == null) null else compact to peaks
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            } ?: return audio?.peaks
        audio = result.first
        return result.second
    }
}

internal class AttachmentPreview(val content: PreparedFile, val thumbnail: ImageBitmap?, val mime: String)

private fun checkSize(size: Long) {
    if (size > attachmentLimit) throw AttachmentTooLarge()
}

// A cloud provider may omit or underreport its size. Never store more than
// the limit or read beyond one extra byte.
internal suspend fun copyAttachment(input: InputStream, output: OutputStream): Long {
    val buffer = ByteArray(64 * 1024)
    var copied = 0L
    while (true) {
        currentCoroutineContext().ensureActive()
        val remaining = attachmentLimit - copied + 1
        val count = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
        if (count < 0) return copied
        if (count == 0) throw IOException()
        copied += count
        checkSize(copied)
        output.write(buffer, 0, count)
    }
}

// Only the camera output is exposed through FileProvider. The exact bytes
// shown in the preview are kept separately until the user confirms or cancels.
internal class AttachmentStore(cache: File) {
    private val id = UUID.randomUUID().toString()
    val photo = File(cache, "captures/$id.jpg")
    private val content = File(cache, "outgoing/$id")
    private val takes = mutableSetOf<File>()
    private var discarded = false

    @Synchronized
    fun createPhoto() {
        if (discarded) throw CancellationException()
        photo.parentFile?.mkdirs()
        if (!photo.createNewFile()) throw IOException()
    }

    @Synchronized
    fun discard() {
        discarded = true
        photo.delete()
        content.delete()
        takes.forEach { it.delete() }
        takes.clear()
    }

    @Synchronized
    fun newTake(): File {
        if (discarded) throw CancellationException()
        val directory = requireNotNull(content.parentFile)
        directory.mkdirs()
        return File.createTempFile("take-", ".m4a", directory).also { takes.add(it) }
    }

    @Synchronized
    fun openTake(file: File): FileOutputStream {
        if (discarded || file !in takes) throw CancellationException()
        return file.outputStream()
    }

    @Synchronized
    fun discardTake(file: File) {
        if (takes.remove(file)) file.delete()
    }

    @Synchronized
    fun recorded(file: File, audio: AudioPreview? = null): AttachmentPreview {
        if (discarded || file !in takes) throw CancellationException()
        val length = file.length()
        check(length in 1..attachmentLimit)
        val take = PreparedFile(file, voiceFileName, length, voice = true, audio = audio)
        return AttachmentPreview(take, null, "audio/mp4")
    }

    @Synchronized
    private fun openContent(): OutputStream {
        if (discarded) throw CancellationException()
        content.parentFile?.mkdirs()
        return content.outputStream().buffered()
    }

    suspend fun stage(name: String, size: Long, open: () -> InputStream): PreparedFile {
        checkSize(size)
        currentCoroutineContext().ensureActive()
        try {
            val copied =
                open().use { input ->
                    openContent().use { output -> copyAttachment(input, output) }
                }
            if (copied == 0L || size > 0 && copied != size) throw IOException()
            return PreparedFile(content, name, copied)
        } catch (error: Exception) {
            content.delete()
            throw error
        }
    }

    suspend fun prepare(context: Context, uri: Uri?, camera: Boolean): AttachmentPreview =
        withContext(Dispatchers.IO) {
            val prepared: PreparedFile
            val mime: String
            if (camera) {
                mime = "image/jpeg"
                try {
                    val name = "IMG_" + date(photo.lastModified(), "yyyyMMdd_HHmmss") + ".jpg"
                    prepared = stage(name, photo.length()) { photo.inputStream() }
                } finally {
                    photo.delete()
                }
            } else {
                require(uri != null && uri.scheme == "content")
                val resolver = context.contentResolver
                var name = ""
                var size = -1L
                resolver.query(
                    uri,
                    arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                    null,
                    null,
                    null,
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val display = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val length = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (display >= 0) name = cursor.getString(display).orEmpty()
                        if (length >= 0 && !cursor.isNull(length)) size = cursor.getLong(length)
                    }
                }
                checkSize(size)
                val types = MimeTypeMap.getSingleton()
                mime = resolver.getType(uri)
                    ?: types.getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
                    ?: "application/octet-stream"
                name = name.substringAfterLast('/').substringAfterLast('\\').trim().ifBlank {
                    "attachment" + types.getExtensionFromMimeType(mime)?.let { ".$it" }.orEmpty()
                }
                val descriptor = resolver.openAssetFileDescriptor(uri, "r") ?: throw IOException()
                prepared = descriptor.use {
                    val length = it.length
                    checkSize(length)
                    stage(name, if (length >= 0) length else size) { it.createInputStream() }
                }
            }
            ensureActive()
            val bitmap =
                try {
                    when {
                        audioAttachment(mime, prepared.name) -> null
                        mime.startsWith("image/") -> imagePreview(prepared.file)
                        mime.startsWith("video/") -> videoPreview(prepared.file)
                        else -> null
                    }
                } catch (_: IOException) {
                    null
                } catch (_: RuntimeException) {
                    null
                }
            ensureActive()
            AttachmentPreview(prepared, bitmap?.asImageBitmap(), mime)
        }
}

internal fun previewDimensions(width: Int, height: Int): Pair<Int, Int> {
    require(width > 0 && height > 0)
    val longest = maxOf(width, height)
    if (longest <= previewEdge) return width to height
    fun fit(value: Int) = (value.toLong() * previewEdge / longest).toInt().coerceAtLeast(1)
    return fit(width) to fit(height)
}

private fun imagePreview(file: File) =
    if (Build.VERSION.SDK_INT >= 28) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            val (width, height) = previewDimensions(info.size.width, info.size.height)
            decoder.setTargetSize(width, height)
        }
    } else {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, options)
        options.inJustDecodeBounds = false
        options.inSampleSize = 1
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > previewEdge)
            options.inSampleSize *= 2
        BitmapFactory.decodeFile(file.path, options)
    }

@Suppress("DEPRECATION")
private fun videoPreview(file: File) =
    if (Build.VERSION.SDK_INT >= 27) {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.path)
            fun dimension(key: Int) = retriever.extractMetadata(key)?.toIntOrNull() ?: previewEdge
            val (width, height) =
                previewDimensions(
                    dimension(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH),
                    dimension(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT),
                )
            retriever.getScaledFrameAtTime(
                0L,
                MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                width,
                height,
            )
        } finally {
            retriever.release()
        }
    } else ThumbnailUtils.createVideoThumbnail(file.path, MediaStore.Video.Thumbnails.MINI_KIND)

internal fun UploadTarget.attachmentPath(encodedName: String, voice: Boolean, replyId: Long? = null): String {
    require(!voice || source == Destination.Chat && encodedName == voiceFileName)
    val endpoint =
        if (replyId == null) path
        else {
            require(source == Destination.Chat && replyId > 0 && "/files?room=" in path)
            path.replaceFirst("/files?room=", "/messages/$replyId/files?room=")
        }
    return endpoint + "&name=" + encodedName + if (voice) "&voice=1" else ""
}

internal suspend fun UploadTarget.send(file: PreparedFile, replyId: Long? = null) =
    suspendCancellableCoroutine<Unit> { continuation ->
        val body = file.file.asRequestBody("application/octet-stream".toMediaType())
        val call = service.uploadRequest(attachmentPath(Uri.encode(file.name), file.voice, replyId), body, file.audio)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    continuation.resumeWith(Result.failure(e))
                }

                override fun onResponse(call: Call, response: Response) {
                    continuation.resumeWith(
                        runCatching { response.use { service.body(it).close() } }
                    )
                }
            }
        )
    }
