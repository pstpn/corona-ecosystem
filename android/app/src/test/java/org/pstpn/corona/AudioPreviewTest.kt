package org.pstpn.corona

import java.io.File
import java.io.IOException
import java.util.Base64
import kotlinx.coroutines.*
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Test

class AudioPreviewTest {
    private val samples = ByteArray(64) { (it * 4).toByte() }.apply {
        this[1] = 127
        this[2] = 128.toByte()
        this[63] = 255.toByte()
    }
    private val encoded = Base64.getEncoder().encodeToString(samples)

    @Test
    fun snapshotDecodesUnsignedLevelsAndRequiresAnIntegerDuration() {
        for (ms in listOf(1, 900, 64_321, Int.MAX_VALUE)) {
            val hint = checkNotNull(AudioPreview.read(json("durationMs" to ms, "waveform" to encoded)))
            assertEquals(ms, hint.durationMs)
            assertEquals(encoded, hint.waveform)
            val peaks = checkNotNull(hint.peaks)
            assertEquals(64, peaks.size)
            assertEquals(0f, peaks.first(), 0f)
            assertEquals(127f / 255, peaks[1], 0f)
            assertEquals(128f / 255, peaks[2], 0f)
            assertEquals(1f, peaks.last(), 0f)
        }
        assertNull(AudioPreview.read(json("waveform" to encoded)))
        for (bad in listOf(-1, 0, Int.MAX_VALUE.toLong() + 1, 1.5, "12", true))
            assertNull(AudioPreview.read(json("durationMs" to bad, "waveform" to encoded)))
    }

    @Test
    fun malformedOrNoncanonicalWaveformKeepsTheDuration() {
        val encoder = Base64.getEncoder()
        val invalid = listOf(
            "", 42, "a".repeat(12_000), encoded.dropLast(2), encoded.dropLast(3) + "x==",
            " " + encoded.substring(1), encoder.encodeToString(ByteArray(63)),
            encoder.encodeToString(ByteArray(65)), encoder.encodeToString(ByteArray(66)),
            Base64.getUrlEncoder().encodeToString(ByteArray(64) { -1 }),
        )
        for (value in invalid) {
            val result = checkNotNull(AudioPreview.read(json("durationMs" to 2300, "waveform" to value)))
            assertEquals(2300, result.durationMs)
            assertNull(result.waveform)
            assertNull(result.peaks)
        }
    }

    @Test
    fun idlePreviewSurvivesAFileRoundTripWithoutChangingItsVoiceMarker() {
        val envelope = FloatArray(4096).apply {
            this[0] = .25f
            this[64 * 32 + 20] = .5f
            this[lastIndex] = 1f
        }
        val hint = checkNotNull(AudioPreview.measured(3_550, envelope))
        val bytes = Base64.getDecoder().decode(hint.waveform)
        assertEquals(64, bytes.size)
        assertEquals(3, bytes.count { it.toInt() != 0 })
        assertEquals(64, bytes.first().toInt())
        assertEquals(128, bytes[32].toInt() and 255)
        assertEquals(255, bytes.last().toInt() and 255)
        val file = json("name" to "voice.m4a", "durationMs" to 3550, "waveform" to checkNotNull(hint.waveform))
        val restored = checkNotNull(AudioPreview.read(file))
        assertEquals("0:04", recordingDurationLabel(restored.durationMs))
        assertArrayEquals(hint.peaks, restored.peaks, 0f)
        assertFalse(file.has("voice"))
        assertEquals(RecordingStyle.File, recordingStyle(file.optBoolean("voice")))
    }

    @Test
    fun authenticatedUploadCarriesOnlyValidOptionalHints() {
        val client = Service("https://example.invalid", "sample")
        val path = "/spaces/3/files?room=7&name=take.m4a"
        val body = byteArrayOf(1, 2, 3).toRequestBody()
        fun upload(metadata: AudioPreview?) = client.uploadRequest(path, body, metadata).request()
        val duration = "X-Corona-Audio-Duration-Ms"
        val waveform = "X-Corona-Audio-Waveform"
        val request = upload(AudioPreview.measured(2210, floatArrayOf(0f, .5f, 1f)))
        assertEquals("POST", request.method)
        assertSame(body, request.body)
        assertEquals("https://example.invalid/api/v1$path", request.url.toString())
        assertEquals("Bearer sample", request.header("Authorization"))
        assertEquals("native", request.header("X-Corona-Client"))
        assertEquals(listOf("2210"), request.headers(duration))
        val encoded = request.headers(waveform).single()
        assertEquals(88, encoded.length)
        assertTrue(encoded.endsWith("=="))
        assertEquals(64, Base64.getDecoder().decode(encoded).size)
        assertNull(upload(null).header(duration))
        assertNull(upload(null).header(waveform))
        assertNull(upload(AudioPreview.measured(0, floatArrayOf(1f))).header(waveform))
        for (bad in listOf(Float.NaN, Float.POSITIVE_INFINITY, -1f, 1.2f)) {
            val partial = upload(AudioPreview.measured(250, floatArrayOf(bad)))
            assertEquals("250", partial.header(duration))
            assertNull(partial.header(waveform))
        }
    }

    @Test
    fun anImmediateSendUsesTheRecorderPeaksAndReviewCanRefineThemOnce() = runBlocking {
        val meter = VoiceMeter()
        assertNull(meter.preview(1000))
        for (value in listOf(50, 100, 25, 0)) meter.sample(value)
        val first = checkNotNull(meter.preview(500_600))
        assertEquals(501, first.durationMs)
        val peaks = checkNotNull(first.peaks)
        assertEquals(128f / 255, peaks.first(), 0f)
        assertEquals(1f, peaks[16], 0f)
        assertEquals(0f, peaks.last(), 0f)
        val take = PreparedFile(File(voiceFileName), voiceFileName, 1024, voice = true, audio = first)
        val release = CompletableDeferred<FloatArray>()
        val analysis = async(start = CoroutineStart.UNDISPATCHED) {
            take.measureAudio(502) { release.await() }
        }
        assertSame(first, take.audio)
        release.complete(floatArrayOf(0f, 1f))
        analysis.await()
        assertEquals(502, take.audio?.durationMs)
        assertNotEquals(first.waveform, take.audio?.waveform)
        take.measureAudio(502) { error("Repeated decode") }
        assertTrue(take.voice)
    }

    @Test
    fun largeLongAndUndecodableAttachmentsDoNotBlockTheUpload() = runBlocking {
        val large = PreparedFile(File("long.wav"), "long.wav", attachmentLimit)
        val long = PreparedFile(File("long.mp3"), "long.mp3", 128)
        val broken = PreparedFile(File("bad.ogg"), "bad.ogg", 128)
        assertNull(large.measureAudio(64_000) { fail(); null })
        assertEquals(64_000, large.audio?.durationMs)
        assertNull(long.measureAudio(voiceLimitMillis + 1) { fail(); null })
        assertEquals(voiceLimitMillis + 1, long.audio?.durationMs)
        assertNull(broken.measureAudio(17_500) { throw IOException() })
        assertEquals(17_500, broken.audio?.durationMs)
        assertNull(broken.audio?.waveform)
        assertNull(broken.measureAudio(17_500) { fail(); null })
        assertFalse(broken.voice)
    }

    @Test
    fun cancellingAReviewKeepsItsOwnHintsAndNeverTouchesTheNextFile() = runBlocking {
        val first = PreparedFile(File("1.mp3"), "1.mp3", 128)
        val second = PreparedFile(File("2.mp3"), "2.mp3", 128)
        val started = CompletableDeferred<Unit>()
        val analysis = launch {
            first.measureAudio(1500) {
                started.complete(Unit)
                awaitCancellation()
            }
        }
        started.await()
        analysis.cancelAndJoin()
        assertTrue(analysis.isCancelled)
        assertEquals(1500, first.audio?.durationMs)
        assertNull(first.audio?.waveform)
        assertNull(second.audio)
        assertEquals("M4A", recordingFormat("voice.m4a"))
        assertEquals("FLAC", recordingFormat("Встреча.FLAC"))
        assertNull(recordingFormat("meeting.unknown"))
    }
}
