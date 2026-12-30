package org.pstpn.corona

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.*
import org.junit.Test

class RecordingTest {
    @Test
    fun shortTranscriptsRevealWholeWordsAndKeepPunctuation() {
        val text = "Да, в семь?"
        val timing = TranscriptTiming(text)
        assertArrayEquals(intArrayOf(4, 6, text.length), timing.ends)
        assertArrayEquals(intArrayOf(2), TranscriptTiming("Да").ends)
        assertTrue(TranscriptTiming("").ends.isEmpty())
        assertTrue(TranscriptTiming(" \t\n").ends.isEmpty())
        val longWord = "Я за электроэнергетику."
        assertArrayEquals(intArrayOf(2, 5, longWord.length), TranscriptTiming(longWord).ends)
        assertArrayEquals(intArrayOf(54, 142, 230), timing.delays)
        assertEquals(523, timing.duration)
        assertEquals(347, transcriptDuration(1))
        assertEquals(0, transcriptDuration(0))
    }

    @Test
    fun longTranscriptsKeepAllWordsWithBoundedWork() {
        val text = "Точно?  Meet me\nо сьомій. 🎙️ ".repeat(1_000)
        val timing = TranscriptTiming(text)
        assertTrue(timing.ends.size in 15..66)
        var previous = 0
        timing.ends.forEachIndexed { index, end ->
            assertTrue(end > previous)
            assertTrue(end == text.length || text[end - 1].isWhitespace())
            if (index < 14) assertEquals(1, text.substring(previous, end).trim().split(Regex("\\s+")).size)
            previous = end
        }
        assertEquals(text.length, previous)
        assertEquals(54, timing.delays[0])
        assertEquals(564, timing.delays[13])
        // The first grouped run follows word 14 by less than half a
        // millisecond at this length. Both round to the same frame.
        assertEquals(564, timing.delays[14])
        for (i in 1 until timing.ends.size) {
            if (i != 14) assertTrue(timing.delays[i] > timing.delays[i - 1])
        }
        assertTrue(timing.delays.last() in 1_090..1_114)
        assertEquals(1_319, timing.duration)
        assertEquals(text, transcriptParagraphs(text).text)
        assertArrayEquals(timing.delays, TranscriptTiming(text).delays)
    }

    @Test
    fun paragraphBreaksRetainOriginalSelectionAndTheTimingOfTheFirstFourteenWords() {
        val text = "Встреча в 19:00 с Аней, Олей и Сашей. ".repeat(40) + "🎙️"
        val body = transcriptParagraphs(text)
        assertEquals(text, body.text)
        assertTrue(body.paragraphStyles.size > 1)
        val sample = TranscriptTiming("слово ".repeat(67))
        assertEquals(41, sample.ends.size)
        assertEquals(14 * 6, sample.ends[13])
        assertEquals(16 * 6, sample.ends[14])
        assertEquals(67 * 6, sample.ends.last())
        assertTrue(sample.delays[14] - sample.delays[13] < sample.delays[1] - sample.delays[0])
    }

    @Test
    fun reducedMotionAndReturningToAScrolledMessageSkipTheRevealButReopeningRestartsIt() {
        val timing = TranscriptTiming("Три слова здесь")
        assertEquals(timing.duration.toFloat(), timing.initial(10L, 10L, false), 0f)
        assertEquals(timing.duration.toFloat(), timing.initial(10L, 2_010L, true), 0f)
        assertEquals(0f, timing.initial(2_010L, 2_010L, true), 0f)
        assertEquals(80f, timing.initial(2_010L, 2_090L, true), 0f)
    }

    @Test
    fun minuteLongSpeechKeepsIndividualAttacksWithinABoundedEnvelope() {
        val samples = ByteBuffer.allocate(2).order(ByteOrder.nativeOrder()).putShort(1_000)
        for (duration in listOf(64_000, 600_000)) {
            val peaks = PeakEnvelope(duration)
            peaks.append(samples, 0, 2, 0, 16_000, 1, 2)
            peaks.append(samples, 0, 2, 250_000, 16_000, 1, 2)
            val levels = requireNotNull(peaks.normalized())
            assertTrue(levels.size in 3_200..4_096)
            assertEquals(2, levels.count { it > 0 })
        }
    }

    @Test
    fun envelopeUsesBothStereoChannelsAndTheOriginalPresentationTime() {
        val pcm = ByteBuffer.allocate(12).order(ByteOrder.nativeOrder())
        pcm.putInt(Int.MAX_VALUE)
        pcm.putShort(0).putShort(-16000)
        pcm.putShort(8000).putShort(0)
        val peaks = PeakEnvelope(1000)
        peaks.append(pcm, 4, 4, 0, 48000, 2, 2)
        peaks.append(pcm, 8, 4, 500_000, 48000, 2, 2)
        val bins = requireNotNull(peaks.normalized())
        assertEquals(1f, bins.first(), 0f)
        assertEquals(.5f, bins[bins.size / 2], .001f)
        assertEquals(2, bins.count { it > 0 })
    }

    @Test
    fun silenceAndInvalidSamplesFallBackToAPlainTrack() {
        val peaks = PeakEnvelope(500)
        val pcm = ByteBuffer.allocate(8).order(ByteOrder.nativeOrder())
        pcm.putFloat(Float.NaN).putFloat(Float.POSITIVE_INFINITY)
        peaks.append(pcm, 0, 8, 0, 16000, 1, 4)
        peaks.append(ByteBuffer.wrap(byteArrayOf(-128)), 0, 1, 0, 16000, 1, 1)
        assertNull(peaks.normalized())
    }

    @Test
    fun aPartialFrameCannotReadPastTheSuppliedAudio() {
        val peaks = PeakEnvelope(500)
        val bytes = ByteBuffer.wrap(byteArrayOf(0, 0, 0, 127))
        peaks.append(bytes, 0, 3, 0, 16000, 2, 2)
        assertNull(peaks.normalized())
        assertThrows(IllegalArgumentException::class.java) {
            peaks.append(bytes, 0, 4, 0, 0, 2, 2)
        }
    }
}
