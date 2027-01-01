package org.pstpn.corona

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class VideoAttachmentTest {
    @get:Rule val folder = TemporaryFolder()

    @Test
    fun tappingAPosterOpensWithoutAutoplayAndTheFrameReusesAnActivePlayer() {
        assertEquals(VideoAction.Open, videoAction(false, false, false, poster = true))
        assertEquals(VideoAction.Play, videoAction(false, false, false, poster = false))
        for (poster in listOf(true, false)) {
            assertEquals(VideoAction.Cancel, videoAction(true, false, false, poster))
            assertEquals(VideoAction.Play, videoAction(false, false, true, poster))
            assertEquals(VideoAction.Pause, videoAction(false, true, true, poster))
        }
    }

    @Test
    fun moviesIncludeLegacyQuickTimeButNeverAudioOrPhotos() {
        assertTrue(videoAttachment("video/quicktime", "Клип.MOV"))
        assertTrue(videoAttachment("application/octet-stream", "IMG_0042.MOV"))
        assertTrue(videoAttachment("video/webm; codecs=vp9", "clip.webm"))
        assertFalse(videoAttachment("video/mp4", "audio.M4A"))
        assertFalse(videoAttachment("video/webm", "audio.weba"))
        assertFalse(videoAttachment("audio/mp4", "clip.mp4"))
        assertFalse(videoAttachment("image/png", "clip.mov"))
        assertFalse(videoAttachment("text/html", "clip.mp4"))
        assertFalse(videoAttachment("application/octet-stream", "movie.mov.txt"))
        assertTrue(videoInLibrary("video/x-unknown", "movie.bin"))
        assertTrue(videoInLibrary("application/octet-stream", "old.mov"))
        assertFalse(videoInLibrary("video/mp4", "minutes.m4a"))
    }

    @Test
    fun authenticatedPathOnlyUsesPositiveIdsAndKnownBoundedLengths() {
        assertEquals("/spaces/31/files/42?preview=1", videoPath(31, 42, attachmentLimit))
        for (size in listOf(0L, -1L, attachmentLimit + 1)) {
            assertThrows(IllegalArgumentException::class.java) { videoPath(1, 2, size) }
        }
        assertThrows(IllegalArgumentException::class.java) { videoPath(0, 2, 1024) }
        assertThrows(IllegalArgumentException::class.java) { videoPath(1, -3, 1024) }
    }

    @Test
    fun visiblePostersReadOnlyBoundedDisjointPartsAndRejectFullResponses() {
        assertTrue(posterRanges(8_191L).isEmpty())
        assertTrue(posterRanges(attachmentLimit + 1).isEmpty())
        for (size in listOf(8_192L, 400_000L, attachmentLimit)) {
            val ranges = posterRanges(size)
            assertEquals(2, ranges.size)
            assertEquals(0L, ranges.first().first)
            assertEquals(size - 1, ranges.last().last)
            assertTrue(ranges.first().last < ranges.last().first)
            val requested = ranges.sumOf { it.last - it.first + 1 }
            assertTrue(requested <= 304 * 1024 && requested < size / 2)
            for (range in ranges) {
                val length = range.last - range.first + 1
                val header = "bytes ${range.first}-${range.last}/$size"
                assertTrue(videoResponseMatches(206, length, header, size, range))
                assertFalse(videoResponseMatches(200, size, null, size, range))
                assertFalse(videoResponseMatches(206, length + 1, header, size, range))
                assertFalse(videoResponseMatches(206, length, header, size + 1, range))
                assertFalse(videoResponseMatches(206, length, null, size, range))
            }
            assertTrue(videoResponseMatches(200, size, null, size, null))
            assertFalse(videoResponseMatches(401, size, null, size, null))
            assertFalse(videoResponseMatches(302, size, null, size, null))
        }
    }

    @Test
    fun partialReadsAndCancellationCannotLeavePrivateVideoFiles() = runBlocking {
        val content = byteArrayOf(1, 2, 3, 4)
        val copy = withPrivateVideo(folder.root, { it.write(content) }) { it.readBytes() }
        assertArrayEquals(content, copy)
        for (length in listOf(3L, 5L)) {
            val error = runCatching {
                withPrivateVideo(folder.root, { copyVideo(content.inputStream(), it, length) { true } }) {
                    fail("Partial file opened")
                }
            }.exceptionOrNull()
            assertTrue(error is IOException)
        }
        val opened = CompletableDeferred<Unit>()
        val job = launch {
            withPrivateVideo(folder.root, { it.write(content) }) {
                opened.complete(Unit)
                awaitCancellation()
            }
        }
        opened.await()
        job.cancelAndJoin()
        assertTrue(folder.root.listFiles().orEmpty().isEmpty())
        assertThrows(CancellationException::class.java) {
            copyVideo(content.inputStream(), ByteArrayOutputStream(), 4L) { false }
        }
        assertTrue(folder.root.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun frameRespectsCameraRotationPortraitAndLargeCaptions() {
        val landscape = VideoTracks(1_920, 1_080, 0, 1)
        assertEquals(16f / 9f, landscape.aspect, .0001f)
        assertEquals(landscape.aspect, landscape.copy(rotation = 180).aspect, 0f)
        for (rotation in listOf(90, 270, -90)) {
            val portrait = landscape.copy(rotation = rotation)
            assertEquals(9f / 16f, portrait.aspect, .0001f)
            assertEquals(382.2f, videoFrameHeight(360f, 780f, portrait.aspect), .01f)
        }
        assertEquals(202.5f, videoFrameHeight(360f, 780f, landscape.aspect), .01f)
        assertEquals(VideoClock.Single, videoClock(361f, 13f, 4, true))
        assertEquals(VideoClock.Stacked, videoClock(280f, 13f, 4, true))
        assertEquals(VideoClock.Above, videoClock(280f, 26f, 4, true))
    }

    @Test
    fun draggingOnlyPreviewsUntilReleaseAndCancellationNeverSeeks() {
        val preview = VideoSeekPreview(64_000)
        val seeks = mutableListOf<Int>()
        for (ms in 0..50_000 step 100) preview.update(ms.toFloat())
        assertEquals(50_000, preview.pending)
        preview.finish()?.let(seeks::add)
        preview.finish()?.let(seeks::add)
        preview.update(65_000f)
        assertEquals(64_000, preview.pending)
        preview.cancel()
        preview.finish()?.let(seeks::add)
        assertEquals(listOf(50_000), seeks)
        preview.update(-1f)
        assertEquals(0, preview.finish())
        assertNull(VideoSeekPreview(0).apply { update(2f) }.finish())
    }

    @Test
    fun missingTrackSilenceAndAnExcessiveDurationAreDifferentFailures() {
        assertEquals("no-audio", videoSpeechIssue(null, 14_000))
        assertNull(videoSpeechIssue(0, 600_000))
        assertEquals("long", videoSpeechIssue(1, 600_001))
        val wave = SpeechWave()
        wave.append(ByteBuffer.allocate(4), 0, 4, 16_000, 1, 2)
        assertEquals("silent", assertThrows(SpeechInputFailure::class.java) { wave.finish() }.code)
        assertEquals("format", assertThrows(SpeechInputFailure::class.java) { SpeechWave().finish() }.code)
        val excessive = SpeechWave()
        val failure = assertThrows(SpeechInputFailure::class.java) {
            excessive.append(ByteBuffer.allocate(1_202), 0, 1_202, 1, 1, 2)
        }
        assertEquals("long", failure.code)
    }

    @Test
    fun localSpeechWaveDownmixesAndCarriesPartialIntervalsAcrossCodecBuffers() {
        val source = ByteBuffer.allocate(32).order(ByteOrder.nativeOrder())
        source.putInt(0)
        repeat(3) { source.putShort(1_000).putShort(3_000) }
        repeat(3) { source.putShort(-2_000).putShort(-4_000) }
        val wave = SpeechWave()
        wave.append(source, 4, 8, 48_000, 2, 2)
        wave.append(source, 12, 16, 48_000, 2, 2)
        val bytes = wave.finish()
        val pcm = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals("RIFF", String(bytes, 0, 4))
        assertEquals("WAVE", String(bytes, 8, 4))
        assertEquals(16_000, pcm.getInt(24))
        assertEquals(1, pcm.getShort(22).toInt())
        assertEquals(4, pcm.getInt(40))
        assertEquals(2_000, pcm.getShort(44).toInt())
        assertEquals(-3_000, pcm.getShort(46).toInt())
        assertEquals(48, bytes.size)
    }
}
