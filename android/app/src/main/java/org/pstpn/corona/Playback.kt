package org.pstpn.corona

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink

internal const val MAX_MOVIE_SIZE = 9_007_199_254_740_991L
private const val DRIVE_LIMIT = 67_108_864L
private const val FEED_LIMIT = 524_288L
private val callRoute = Regex("/spaces/([1-9][0-9]{0,18})/rooms/([1-9][0-9]{0,18})/call")
private val sessionId = Regex("[A-Za-z0-9_-]{16}")
private val contentRange = Regex("bytes ([0-9]{1,16})-([0-9]{1,16})/([0-9]{1,16})")
private val random = SecureRandom()

internal fun movieURL(prefix: String): String =
    ROOM_URL + prefix + "/" + ByteArray(24).also { random.nextBytes(it) }
        .joinToString("") { "%02x".format(it) }

private fun callSpace(route: String): Long {
    val ids = requireNotNull(callRoute.matchEntire(route)).groupValues
    require(ids[2].toLongOrNull() != null)
    return ids[1].toLong()
}

internal fun driveVideoPath(route: String, file: Long): String {
    require(file > 0)
    return "/spaces/${callSpace(route)}/files/$file?preview=1"
}

private fun streamPath(route: String, id: String): String {
    callSpace(route)
    require(sessionId.matches(id))
    return "$route/playback/$id"
}

internal fun movieMime(value: String, sharing: Boolean): Boolean =
    value == "video/mp4" || value == "video/webm" || (sharing && value == "video/quicktime")

internal data class SharedVideo(val id: String, val size: Long, val mime: String, val own: Boolean) {
    init {
        require(sessionId.matches(id) && size in 1..MAX_MOVIE_SIZE && movieMime(mime, true))
    }

    fun permits(sharedPick: Boolean, length: Long, type: String): Boolean =
        sharedPick && own && length == size && type == mime
}

// A successful "next" reply grants exactly one read. No JS request can
// choose a different position, length or file, or reuse a previous grant.
internal class FeedPermit(private val video: SharedVideo) {
    private var bytes: LongRange? = null

    fun offer(id: String, offset: Long, limit: Long) {
        bytes = null
        require(video.own && id == video.id)
        require(offset in 0 until video.size && offset % FEED_LIMIT == 0L)
        require(limit == minOf(FEED_LIMIT, video.size - offset))
        bytes = offset until offset + limit
    }

    fun take(id: String, offset: Long, limit: Long): LongRange {
        val accepted = requireNotNull(bytes)
        require(id == video.id && offset == accepted.first && limit == accepted.last - offset + 1)
        bytes = null
        return accepted
    }

    fun clear() {
        bytes = null
    }
}

internal class FeedBody(private val channel: FileChannel, private val bytes: LongRange) :
    RequestBody() {
    init {
        require(bytes.first >= 0 && !bytes.isEmpty() && bytes.last < MAX_MOVIE_SIZE)
        require(contentLength() <= FEED_LIMIT)
    }

    override fun contentType() = "application/octet-stream".toMediaType()
    override fun contentLength() = bytes.last - bytes.first + 1
    override fun isOneShot() = true

    override fun writeTo(sink: BufferedSink) {
        val buffer = ByteBuffer.allocate(16_384)
        var at = bytes.first
        while (at <= bytes.last) {
            buffer.clear()
            buffer.limit(minOf(buffer.capacity().toLong(), bytes.last - at + 1).toInt())
            val read = channel.read(buffer, at)
            if (read <= 0) throw IOException()
            sink.write(buffer.array(), 0, read)
            at += read
        }
    }
}

internal class MoviePublisher(
    private val route: CallTarget,
    private val video: SharedVideo,
    private val file: FileChannel,
) {
    private val path = streamPath(route.path, video.id)
    private val permit = FeedPermit(video)
    private var polling: Call? = null
    private var uploading: Call? = null
    private var closed = false

    fun close() {
        closed = true
        permit.clear()
        polling?.cancel()
        uploading?.cancel()
    }

    // A single demand may overlap a single, already authorized upload.
    private suspend fun exchange(call: Call, poll: Boolean): Obj {
        check(!closed && file.isOpen)
        if (poll) {
            check(polling == null)
            polling = call
        } else {
            check(uploading == null)
            uploading = call
        }
        try {
            val result =
                withContext(Dispatchers.IO) {
                    call.execute().use { reply ->
                        if (!reply.isSuccessful) throw ServiceError(reply.code, localCopy("Connection lost"))
                        val body = reply.body.source()
                        require(!body.request(4_097))
                        Obj(body.readUtf8())
                    }
                }
            check(!closed && file.isOpen)
            return result
        } finally {
            if (poll) polling = null else uploading = null
        }
    }

    suspend fun next(id: String, params: Obj): Obj {
        check(id == video.id && video.own && polling == null)
        permit.clear()
        val call = route.service.watchDemand(route.path, params)
        call.timeout().timeout(12, TimeUnit.SECONDS)
        val reply = exchange(call, poll = true)
        if (reply.opt("idle") == true) return json("idle" to true)
        val offset = requireNotNull(reply.integer("offset"))
        val limit = requireNotNull(reply.integer("limit"))
        permit.offer(id, offset, limit)
        return json("offset" to offset, "limit" to limit)
    }

    suspend fun feed(id: String, offset: Long, limit: Long): Obj {
        val bytes = permit.take(id, offset, limit)
        val call = route.service.request("$path/$offset", "POST", FeedBody(file, bytes))
        call.timeout().timeout(20, TimeUnit.SECONDS)
        check(exchange(call, poll = false).opt("ok") == true)
        return json("ok" to true)
    }
}

internal data class VideoInfo(val size: Long, val mime: String)

// Pin the server's byte count and type across all seeks. A Drive snapshot
// contains the file ID only, so the first valid response supplies both.
internal class PlaybackSource private constructor(
    val path: String,
    private val drive: Boolean,
    initial: VideoInfo?,
) {
    @Volatile var info: VideoInfo? = initial
        private set

    companion object {
        fun stream(route: String, video: SharedVideo): PlaybackSource {
            require(!video.own)
            return PlaybackSource(
                streamPath(route, video.id),
                false,
                VideoInfo(video.size, video.mime),
            )
        }

        fun drive(route: String, file: Long) =
            PlaybackSource(driveVideoPath(route, file), true, null)
    }

    @Synchronized
    fun checked(range: String?, response: Response): VideoInfo {
        val mime = requireNotNull(response.headers.values("Content-Type").singleOrNull())
        require(movieMime(mime, !drive))
        require(response.headers.values("Content-Encoding").all { it.equals("identity", true) })
        val length = response.body.contentLength()
        val ranges = response.headers.values("Content-Range")
        val total =
            when (response.code) {
                200 -> {
                    require(ranges.isEmpty() && length > 0)
                    length
                }
                206 -> {
                    require(range != null)
                    val parts = requireNotNull(contentRange.matchEntire(ranges.single())).groupValues
                    val size = parts[3].toLong()
                    val expected = requireNotNull(movieRange(range, size))
                    require(parts[1].toLong() == expected.first && parts[2].toLong() == expected.last)
                    size
                }
                else -> throw IOException()
            }
        require(total in 1..(if (drive) DRIVE_LIMIT else MAX_MOVIE_SIZE))
        val requested = requireNotNull(movieRange(range, total))
        if (response.code == 200) require(requested == 0L until total)
        val expectedLength = requested.last - requested.first + 1
        val lengths = response.headers.values("Content-Length")
        require(lengths.isEmpty() || lengths.singleOrNull()?.toLongOrNull() == expectedLength)
        require(length == -1L || length == expectedLength)
        val checked = VideoInfo(total, mime)
        require(info == null || info == checked)
        info = checked
        return checked
    }
}

internal fun movieRange(header: String?, total: Long): LongRange? {
    if (total <= 0) return null
    if (header == null) return 0L until total
    val match =
        Regex("bytes=([0-9]*)-([0-9]*)", RegexOption.IGNORE_CASE).matchEntire(header.trim())
            ?: return null
    val (start, end) = match.destructured
    if (start.isEmpty()) {
        val suffix = end.toLongOrNull()?.takeIf { it > 0 } ?: return null
        return maxOf(0L, total - suffix) until total
    }
    val from = start.toLongOrNull() ?: return null
    val to = if (end.isEmpty()) total - 1 else end.toLongOrNull() ?: return null
    return if (from >= total || to < from) null else from..minOf(to, total - 1)
}

internal fun roomMediaRequest(headers: Map<String, String>): Boolean {
    val fields = headers.mapKeys { it.key.lowercase() }
    if (fields["sec-fetch-dest"]?.let { it != "video" } == true) return false
    if (fields["sec-fetch-site"]?.let { it != "same-origin" } == true) return false
    if (fields["origin"]?.let { it != ROOM_ORIGIN } == true) return false
    if (fields["referer"]?.let { it != ROOM_URL && it != ROOM_ORIGIN } == true) return false
    return fields["referer"] != null || fields["origin"] != null || fields["sec-fetch-site"] != null
}

internal fun canReadMovie(request: WebResourceRequest, url: String): Boolean =
    request.method == "GET" && !request.isForMainFrame && request.url.toString() == url &&
        roomMediaRequest(request.requestHeaders.orEmpty())

internal fun requestedRange(request: WebResourceRequest): String? =
    request.requestHeaders.orEmpty().entries.firstOrNull { it.key.equals("Range", true) }?.value

private fun movieHeaders(info: VideoInfo) =
    mutableMapOf(
        "Accept-Ranges" to "bytes",
        "Content-Type" to info.mime,
        "Cache-Control" to "no-store",
        "Cross-Origin-Resource-Policy" to "same-origin",
        "X-Content-Type-Options" to "nosniff",
    )

private fun invalidRange(info: VideoInfo): WebResourceResponse {
    val headers = movieHeaders(info)
    headers["Content-Range"] = "bytes */${info.size}"
    headers["Content-Length"] = "0"
    return WebResourceResponse(
        info.mime, null, 416, "Range Not Satisfiable", headers, ByteArray(0).inputStream()
    )
}

internal fun movieResponse(
    info: VideoInfo,
    range: String?,
    open: (LongRange) -> InputStream,
): WebResourceResponse {
    val total = info.size
    val bytes = movieRange(range, total) ?: return invalidRange(info)
    val headers = movieHeaders(info)
    headers["Content-Length"] = (bytes.last - bytes.first + 1).toString()
    if (range != null) headers["Content-Range"] = "bytes ${bytes.first}-${bytes.last}/$total"
    return WebResourceResponse(
        info.mime,
        null,
        if (range == null) 200 else 206,
        if (range == null) "OK" else "Partial Content",
        headers,
        open(bytes),
    )
}

// Some WebView versions seek the response stream to the absolute start of
// the range themselves. Both local and HTTP readers must count it only once.
internal class MovieInput(
    private val bytes: LongRange,
    private val release: () -> Unit,
    private val readAt: (ByteArray, Int, Int, Long) -> Int,
) : InputStream() {
    constructor(file: FileChannel, bytes: LongRange) :
        this(bytes, {}, { buffer, offset, size, position ->
            val n = file.read(ByteBuffer.wrap(buffer, offset, size), position)
            if (file.isOpen) n else -1
        })

    private var position = 0L
    private val closed = AtomicBoolean()

    override fun skip(count: Long): Long {
        if (closed.get() || count <= 0) return 0
        val amount = minOf(count, bytes.last + 1 - position)
        position += amount
        return amount
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        position = maxOf(position, bytes.first)
        if (closed.get() || position > bytes.last) {
            close()
            return -1
        }
        val size = minOf(length.toLong(), bytes.last - position + 1).toInt()
        val n =
            try {
                readAt(buffer, offset, size, position)
            } catch (_: IOException) {
                -1
            }
        if (n <= 0 || closed.get()) {
            close()
            return -1
        }
        position += n
        if (position > bytes.last) close()
        return n
    }

    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) == 1) one[0].toInt() and 255 else -1
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) release()
    }
}

// Register before waiting for headers so even a stalled host can be
// disconnected. Never hold the lock while cancelling a socket.
internal class MovieDownloads {
    private var active: MutableSet<Call>? = mutableSetOf()

    @Synchronized
    fun register(call: Call): Boolean = active?.add(call) == true

    @Synchronized
    fun remove(call: Call) {
        active?.remove(call)
    }

    fun close() {
        val pending = synchronized(this) { active.also { active = null } }
        pending?.forEach { it.cancel() }
    }
}

internal class RemoteMovie(private val service: Service, private val source: PlaybackSource) {
    val url = movieURL("__watch")
    private val downloads = MovieDownloads()

    fun close() = downloads.close()

    fun response(request: WebResourceRequest): WebResourceResponse? {
        if (!canReadMovie(request, url)) return null
        val range = requestedRange(request)
        val known = source.info
        if (range != null && range.length > 64) return null
        if (movieRange(range, known?.size ?: MAX_MOVIE_SIZE) == null)
            return known?.let(::invalidRange)
        val call = service.playbackRequest(source.path, range)
        if (!downloads.register(call)) return null
        var opened: Response? = null
        try {
            val reply = call.execute()
            opened = reply
            val info = source.checked(range, reply)
            check(!call.isCanceled())
            return movieResponse(info, range) { bytes ->
                val body = reply.body.source()
                var cursor = bytes.first
                val release = {
                    downloads.remove(call)
                    if (cursor <= bytes.last) call.cancel()
                    reply.close()
                }
                MovieInput(bytes, release) { buffer, offset, size, position ->
                    if (call.isCanceled()) return@MovieInput -1
                    if (cursor < position) body.skip(position - cursor)
                    val read = body.read(buffer, offset, size)
                    cursor = position + maxOf(0, read)
                    if (call.isCanceled()) -1 else read
                }
            }
        } catch (_: Exception) {
            downloads.remove(call)
            call.cancel()
            opened?.close()
            return null
        }
    }
}
