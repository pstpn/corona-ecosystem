package org.pstpn.corona

import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class WatchBridgeTest {
    private val call = "/spaces/7/rooms/12/call"
    private val session = "abc_DEF-12345678"

    @Test
    fun onlyAConfirmedShareCanSupplyAnOwnersMovie() {
        val movie = SharedVideo(session, 321, "video/quicktime", true)
        assertTrue(movie.permits(true, 321, "video/quicktime"))
        assertFalse(movie.permits(false, 321, "video/quicktime"))
        assertFalse(movie.permits(true, 322, "video/quicktime"))
        assertFalse(movie.permits(true, 321, "video/mp4"))
        assertFalse(movie.copy(own = false).permits(true, 321, "video/quicktime"))
        assertFalse(movieMime("video/quicktime", false))
        assertThrows(IllegalArgumentException::class.java) { movie.copy(id = "$session/other") }
        assertThrows(IllegalArgumentException::class.java) { movie.copy(mime = "text/html") }
        assertThrows(IllegalArgumentException::class.java) { movie.copy(size = 0) }
        assertThrows(IllegalArgumentException::class.java) { movie.copy(size = MAX_MOVIE_SIZE + 1) }
    }

    @Test
    fun aDemandAuthorizesOnlyOneExactBlockOfTheSameSession() {
        val grant = FeedPermit(SharedVideo(session, 524_301, "video/mp4", true))
        assertThrows(IllegalArgumentException::class.java) { grant.take(session, 0, 524_288) }
        assertThrows(IllegalArgumentException::class.java) { grant.offer(session, 0, 524_289) }
        assertThrows(IllegalArgumentException::class.java) { grant.offer(session, 1, 524_288) }
        assertThrows(IllegalArgumentException::class.java) { grant.offer(session, 524_288, 14) }
        grant.offer(session, 0, 524_288)
        assertThrows(IllegalArgumentException::class.java) { grant.take("other", 0, 524_288) }
        assertThrows(IllegalArgumentException::class.java) { grant.take(session, 0, 83) }
        assertThrows(IllegalArgumentException::class.java) { grant.take(session, 524_288, 13) }
        assertEquals(0L..524_287L, grant.take(session, 0, 524_288))
        assertThrows(IllegalArgumentException::class.java) { grant.take(session, 0, 524_288) }
        grant.offer(session, 524_288, 13)
        assertEquals(524_288L..524_300L, grant.take(session, 524_288, 13))
        grant.offer(session, 524_288, 13)
        grant.clear()
        assertThrows(IllegalArgumentException::class.java) { grant.take(session, 524_288, 13) }
    }

    @Test
    fun feedReadsJustTheRequestedBytesWithoutMovingThePlayersFilePosition() {
        val fixture = java.io.File.createTempFile("slice", ".bin")
        try {
            val data = ByteArray(524_288 + 22_123) { (it % 251).toByte() }
            fixture.writeBytes(data)
            fixture.inputStream().use { file ->
                val body = FeedBody(file.channel, 524_288L until data.size.toLong())
                val sink = okio.Buffer()
                body.writeTo(sink)
                assertEquals(22_123L, body.contentLength())
                assertEquals("application/octet-stream", body.contentType().toString())
                assertTrue(body.isOneShot())
                assertArrayEquals(data.copyOfRange(524_288, data.size), sink.readByteArray())
                assertEquals(0L, file.channel.position())
                assertThrows(IllegalArgumentException::class.java) {
                    FeedBody(file.channel, 0L..524_288L)
                }
            }
        } finally {
            fixture.delete()
        }
    }

    @Test
    fun watchVersionAndOwnershipControlTheLiveSource() {
        val state = WatchedFile()
        assertTrue(state.update(1, session, "stream", "", 680, "video/webm", true))
        assertEquals(SharedVideo(session, 680, "video/webm", true), state.shared)
        assertFalse(state.update(2, session, "stream", "", 680, "video/webm", true))
        assertTrue(state.update(3, session, "stream", "", 680, "video/webm", false))
        assertFalse(checkNotNull(state.shared).own)
        assertFalse(state.update(2, session, "stream", "", 680, "video/webm", true))
        assertTrue(state.update(4, session, "stream", "private-path", 680, "video/webm", true))
        assertNull(state.shared)
        assertTrue(state.update(5, null, null, null))
        assertNull(state.shared)
        assertFalse(state.update(3, session, "stream", "", 680, "video/webm", true))
    }

    @Test
    fun viewerReceivesAnOpaqueRoomUrlAndOnlyVerifiedBytesFromTheCallRoute() {
        val movie = SharedVideo(session, 6_000_000_000L, "video/quicktime", false)
        val source = PlaybackSource.stream(call, movie)
        assertEquals("$call/playback/$session", source.path)
        assertThrows(IllegalArgumentException::class.java) {
            PlaybackSource.stream(call, movie.copy(own = true))
        }
        assertThrows(IllegalArgumentException::class.java) {
            PlaybackSource.stream("$call/other", movie)
        }
        val url = movieURL("__watch")
        assertTrue(url.matches(Regex("https://org[.]pstpn[.]corona/__watch/[0-9a-f]{48}")))
        assertNotEquals(url, movieURL("__watch"))
        assertFalse(url.contains(session))
        val header = "bytes 5999999996-5999999999/6000000000"
        response(header, movie.mime).use {
            assertEquals(VideoInfo(movie.size, movie.mime), source.checked("bytes=-4", it))
        }
        response(header, "video/mp4").use {
            assertThrows(IllegalArgumentException::class.java) { source.checked("bytes=-4", it) }
        }
        response("bytes 8-11/16", movie.mime).use {
            assertThrows(IllegalArgumentException::class.java) { source.checked("bytes=8-11", it) }
        }
    }

    @Test
    fun progressiveDrivePlaybackChecksContentTypeLengthAndRangeOnEverySeek() {
        val source = PlaybackSource.drive(call, 31)
        assertEquals("/spaces/7/files/31?preview=1", source.path)
        response("bytes 8-11/16").use {
            assertEquals(VideoInfo(16, "video/mp4"), source.checked("bytes=8-11", it))
        }
        for (invalid in listOf(
            response("bytes 8-11/16", mime = "video/quicktime"),
            response("bytes 8-11/16", mime = "video/webm"),
            response("bytes 8-11/17"),
            response("bytes 7-10/16"),
            response("bytes 8-11/16", length = 3),
            response("bytes 8-11/16", code = 200),
        )) invalid.use {
            assertThrows(IllegalArgumentException::class.java) { source.checked("bytes=8-11", it) }
        }
        val full = response("unused", code = 200).newBuilder().removeHeader("Content-Range").build()
        full.use {
            val complete = PlaybackSource.drive(call, 32)
            assertEquals(VideoInfo(4, "video/mp4"), complete.checked(null, it))
            assertThrows(IllegalArgumentException::class.java) { complete.checked("bytes=1-2", it) }
        }
    }

    @Test
    fun closingThePlayerCancelsPendingGetsAndDeniesLateRequests() {
        val service = Service("https://example.org", "test-token")
        val video = SharedVideo(session, 40_123_456, "video/mp4", false)
        for (source in listOf(PlaybackSource.stream(call, video), PlaybackSource.drive(call, 9))) {
            val downloads = MovieDownloads()
            val completed = service.playbackRequest(source.path, "bytes=0-9")
            val waiting = service.playbackRequest(source.path, "bytes=10-")
            val seek = service.playbackRequest(source.path, "bytes=123-456")
            assertEquals("GET", waiting.request().method)
            assertEquals("bytes=10-", waiting.request().header("Range"))
            assertEquals("Bearer test-token", waiting.request().header("Authorization"))
            assertFalse(waiting.request().url.toString().contains("test-token"))
            assertTrue(downloads.register(completed))
            downloads.remove(completed)
            assertTrue(downloads.register(waiting))
            assertTrue(downloads.register(seek))
            downloads.close()
            downloads.close()
            assertFalse(completed.isCanceled())
            assertTrue(waiting.isCanceled())
            assertTrue(seek.isCanceled())
            assertFalse(downloads.register(service.playbackRequest(source.path, null)))
        }
    }

    @Test
    fun networkRangesAvoidADoubleSeekAndReleaseTheConnectionOnClose() {
        var releases = 0
        val data = byteArrayOf(1, 2, 3, 4)
        val input = MovieInput(4_000_000_000L..4_000_000_003L, { releases++ }) {
            buffer, offset, length, at ->
            assertEquals(4_000_000_000L, at)
            assertEquals(4, length)
            data.copyInto(buffer, offset)
            length
        }
        assertEquals(4_000_000_000L, input.skip(4_000_000_000L))
        assertArrayEquals(data, input.readBytes())
        input.close()
        assertEquals(1, releases)
        assertEquals(-1, input.read())
    }

    @Test
    fun onlyProviderEmbedPagesAreFrameDestinations() {
        val youtube = "www.youtube-nocookie.com/embed/abcdefghijk"
        for (page in
            listOf(
                "$youtube?playsinline=1&enablejsapi=1",
                "player.vimeo.com/video/123?dnt=1",
                "rutube.ru/play/embed/" + "f0".repeat(16),
                "vkvideo.ru/video_ext.php?oid=-8&id=9&js_api=1",
            )
        ) assertTrue(page, playerFrame("https://$page"))
        for (url in
            listOf(
                "http://$youtube",
                "https://name@$youtube",
                "https://www.youtube-nocookie.com.example.org/embed/abcdefghijk",
                "https://www.youtube-nocookie.com:8443/embed/abcdefghijk",
                "https://www.youtube-nocookie.com/watch?v=abcdefghijk",
                "https://player.vimeo.com/video/123/other",
                "https://rutube.ru/play/embed/123",
                "https://vkvideo.ru/video_ext.php",
                "https://vk.com/video_ext.php?oid=8&id=9",
                "https://org.pstpn.corona/",
                "content://media/1",
                "file:///android_asset/call.html",
            )
        ) assertFalse(url, playerFrame(url))
    }

    @Test
    fun onlyARequestFromTheRoomCanReadTheLocalVideo() {
        val headers =
            mapOf(
                "Referer" to "https://org.pstpn.corona/",
                "Sec-Fetch-Dest" to "video",
                "Sec-Fetch-Site" to "same-origin",
            )
        assertTrue(roomMediaRequest(headers))
        assertTrue(roomMediaRequest(mapOf("origin" to "https://org.pstpn.corona")))
        assertFalse(roomMediaRequest(emptyMap()))
        assertFalse(roomMediaRequest(headers + ("Origin" to "https://player.vimeo.com")))
        assertFalse(roomMediaRequest(headers + ("Sec-Fetch-Site" to "cross-site")))
        assertFalse(roomMediaRequest(headers + ("Sec-Fetch-Dest" to "iframe")))
        assertFalse(roomMediaRequest(headers + ("Referer" to "https://org.pstpn.corona.example.org/")))
    }

    @Test
    fun movieRangesKeepLongOffsetsAndRejectInvalidRequests() {
        val total = 6_000_000_000L
        assertEquals(0L until total, movieRange(null, total))
        assertEquals(0L..0L, movieRange("bytes=0-0", total))
        assertEquals(5_999_999_999L..5_999_999_999L, movieRange("bytes=5999999999-", total))
        assertEquals(5_999_999_998L..5_999_999_999L, movieRange("bytes=-2", total))
        assertEquals(3L..8L, movieRange("bytes=3-20", 9L))
        assertEquals(0L..8L, movieRange("bytes=-20", 9L))
        val invalid =
            listOf(
                "0-2",
                "bytes=-0",
                "bytes=3-1",
                "bytes=9-",
                "bytes=1-2,4-5",
                "bytes=9223372036854775808-",
                "bytes=-",
            )
        for (range in invalid) assertNull(movieRange(range, 9L))
    }

    @Test
    fun overlappingMediaRequestsKeepSeparateOffsetsAndShareRevocation() {
        val fixture = java.io.File.createTempFile("movie", ".bin")
        try {
            fixture.writeBytes(ByteArray(16) { it.toByte() })
            fixture.inputStream().use { file ->
                val first = MovieInput(file.channel, 7L..10L)
                val second = MovieInput(file.channel, 5L..8L)
                assertEquals(7, first.read())
                assertEquals(5L, second.skip(5))
                assertEquals(5, second.read())
                assertArrayEquals(byteArrayOf(8, 9, 10), first.readBytes())
                first.close()
                assertEquals(6, second.read())
                file.close()
                assertEquals(-1, second.read())
            }
        } finally {
            fixture.delete()
        }
    }

    @Test
    fun localPlaybackChangesOnlyWhenTheViewingSessionChanges() {
        val watch = WatchedFile()
        assertFalse(watch.update(1, null, null, null))
        assertTrue(watch.update(2, "one", "local", ""))
        assertTrue(watch.local)
        assertFalse(watch.update(3, "one", "local", ""))
        assertTrue(watch.update(4, "two", "local", ""))
        assertTrue(watch.update(5, null, null, null))
        assertFalse(watch.update(4, "two", "local", ""))
        assertFalse(watch.local)
        assertNull(watch.session)
    }

    @Test
    fun staleRoomSnapshotsCannotRestoreVideoAccess() {
        val watch = WatchedFile()
        assertTrue(watch.update(2, "one", "drive", "11"))
        assertEquals(11L, watch.file)
        assertFalse(watch.update(3, "one", "drive", "11"))
        assertTrue(watch.update(4, "two", "drive", "11"))
        assertTrue(watch.update(5, null, null, null))
        assertFalse(watch.update(3, "one", "drive", "11"))
        assertFalse(watch.update(5, "two", "drive", "11"))
        assertNull(watch.file)
        watch.update(6, "three", "youtube", "11111111111")
        assertNull(watch.file)
        watch.update(7, "four", "drive", "011")
        assertNull(watch.file)
        watch.update(8, "five", "drive", "-11")
        assertNull(watch.file)
    }

    @Test
    fun videoRequestsStayBoundToTheCallRouteAndOneByteRange() {
        val request =
            Service("https://example.org", "test-token")
                .playbackRequest(driveVideoPath(call, 31), "bytes=16-23")
                .request()
        assertEquals("GET", request.method)
        assertEquals("https://example.org/api/v1/spaces/7/files/31?preview=1", request.url.toString())
        assertEquals("Bearer test-token", request.header("Authorization"))
        assertEquals("bytes=16-23", request.header("Range"))
        assertEquals("identity", request.header("Accept-Encoding"))
        assertThrows(IllegalArgumentException::class.java) { driveVideoPath("$call?space=3", 31) }
        assertThrows(IllegalArgumentException::class.java) { driveVideoPath(call, 0) }
        assertNull(movieRange("bytes=67108864-", 67_108_864))
    }

    private fun response(
        range: String,
        mime: String = "video/mp4",
        code: Int = 206,
        length: Int = 4,
    ) =
        Response.Builder()
            .request(Request.Builder().url("https://example.org/").build())
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message("Test")
            .header("Content-Type", mime)
            .header("Content-Range", range)
            .body(ByteArray(length).toResponseBody())
            .build()

    @Test
    fun aPartialVideoResponseMustMatchTheRangeTypeAndSize() {
        val piece = PlaybackSource.drive(call, 31)
        response("bytes 8-11/16").use { assertEquals(16L, piece.checked("bytes=8-11", it).size) }
        response("bytes 8-9/10", "video/webm", length = 2).use {
            assertEquals(10L, PlaybackSource.drive(call, 32).checked("bytes=8-11", it).size)
        }
        for (reply in
            listOf(
                response("bytes 8-11/16", code = 200),
                response("bytes 8-11/16", "text/html"),
                response("bytes 0-3/16"),
                response("bytes 8-13/16"),
                response("bytes 8-11/10"),
                response("bytes 8-11/16", length = 5),
                response("bytes 8-11/67108865"),
                response("bytes 8-11/*"),
            )
        )
            reply.use {
                assertThrows(IllegalArgumentException::class.java) { piece.checked("bytes=8-11", it) }
            }
    }
}
