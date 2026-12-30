package org.pstpn.corona

import androidx.compose.ui.geometry.Offset
import kotlin.math.pow
import org.junit.Assert.*
import org.junit.Test

class RecordingTimelineTest {
    @Test
    fun onlyMarkedChatRecordingsUseTheSingleRow() {
        assertEquals(RecordingStyle.Voice, recordingStyle(true))
        assertEquals(RecordingStyle.File, recordingStyle(false))
        assertFalse(stackRecordingTitle(355f, 52f, true, 1f))
        assertTrue(stackRecordingTitle(250f, 52f, true, 1f))
        assertTrue(stackRecordingTitle(300f, 86f, true, 2f))
        assertFalse(stackRecordingTitle(300f, 86f, false, 2f))
    }

    private fun gesture(density: Float = 1f) =
        RecordingScrub(Offset(10f, 20f) * density, 200f * density, 8f * density, 24f * density)

    @Test
    fun tapAndInitialHorizontalTravelGoDirectlyToTheFinger() {
        val tap = gesture()
        assertNull(tap.move(Offset(11f, 21f)))
        assertEquals(.06f, tap.release(Offset(12f, 22f))!!, .0001f)
        assertNull(tap.release(Offset(12f, 22f)))
        val drag = gesture()
        assertEquals(.35f, drag.move(Offset(70f, 25f))!!, .0001f)
        assertEquals(.5f, drag.release(Offset(100f, 25f))!!, .0001f)
    }

    @Test
    fun verticalIntentIsLeftToTheListAndCannotBecomeASeekLater() {
        val drag = gesture()
        assertNull(drag.move(Offset(14f, 30f)))
        assertTrue(drag.ended)
        assertNull(drag.move(Offset(180f, 30f)))
        assertNull(drag.release(Offset(180f, 30f)))
        assertNull(gesture().release(Offset(14f, -10f)))
    }

    @Test
    fun fineMotionIsOneFifthSpeedOnBothSidesWithNoJumpAtEitherBoundary() {
        for (density in listOf(1f, 1.5f, 3f)) {
            for (sign in listOf(-1f, 1f)) {
                val drag = gesture(density)
                fun move(x: Float, y: Float) = drag.move(Offset(x, 20f + sign * y) * density)!!
                assertEquals(.3f, move(60f, 0f), .0001f)
                assertEquals(.4f, move(80f, 24f), .0001f)
                assertFalse(drag.fine)
                assertEquals(.4f, move(94f, 25f), .0001f)
                assertTrue(drag.fine)
                assertEquals(.42f, move(114f, 38f), .0001f)
                assertEquals(.41f, move(104f, 25f), .0001f)
                assertEquals(.41f, move(117f, 24f), .0001f)
                assertFalse(drag.fine)
                assertEquals(.51f, move(137f, 10f), .0001f)
            }
        }
    }

    @Test
    fun reversalsAtClampedEndsDoNotRequireOvershootToBeUndone() {
        val drag = gesture()
        assertEquals(1f, drag.move(Offset(280f, 20f))!!, 0f)
        assertEquals(.99f, drag.move(Offset(278f, 20f))!!, .0001f)
        assertEquals(0f, drag.move(Offset(-40f, 20f))!!, 0f)
        assertEquals(0f, drag.move(Offset(-40f, 60f))!!, 0f)
        assertEquals(.002f, drag.release(Offset(-38f, 60f))!!, .0001f)
    }

    @Test
    fun cancellingNeverCommitsAndANewGestureStartsAtItsOwnPosition() {
        val drag = gesture()
        drag.move(Offset(40f, 20f))
        drag.move(Offset(40f, -20f))
        drag.cancel()
        assertNull(drag.release(Offset(100f, -20f)))
        assertEquals(.5f, gesture().release(Offset(100f, 20f))!!, 0f)
        assertNull(RecordingScrub(Offset.Zero, 0f, 8f, 24f).release(Offset.Zero))
    }

    @Test
    fun timeLabelsStayStableAtTheStartAndEndOfShortAndLongRecordings() {
        assertEquals("0:00", voiceTime(-1))
        assertEquals("0:00", voiceTime(999))
        assertEquals("0:01", voiceTime(1_000))
        assertEquals("1:00", voiceTime(60_000))
        assertEquals("120:09", voiceTime(7_209_999))
        assertEquals("–:––", recordingDurationLabel(null))
        assertEquals("–:––", recordingDurationLabel(0))
        assertEquals("0:01", recordingDurationLabel(250))
        assertEquals("0:02", recordingDurationLabel(1_550))
        assertEquals("1:04", recordingDurationLabel(64_000))
        assertEquals("120:10", recordingDurationLabel(7_209_999))
        assertEquals("0:00", recordingPositionLabel(0, 1_550))
        assertEquals("0:01", recordingPositionLabel(1_200, 1_550))
        assertEquals("0:02", recordingPositionLabel(1_550, 1_550))
    }

    @Test
    fun captionsOmitTheAudioFormatOnlyInTheVisibleTitle() {
        assertEquals("Встреча в 7.30", recordingTitle("Встреча в 7.30.M4A"))
        assertEquals("Audio", recordingTitle("Audio"))
        assertEquals("Voice.final", recordingTitle("Voice.final"))
        assertEquals(".mp3", recordingTitle(".mp3"))
    }

    @Test
    fun syllablesBlendEachWindowsMeanAndPeakWithoutInventingAudio() {
        assertNull(syllableHeights(null, 192f, 38f))
        assertNull(syllableHeights(floatArrayOf(), 192f, 38f))
        assertNull(syllableHeights(floatArrayOf(.2f), 0f, 38f))
        val samples = FloatArray(60) { if (it % 2 == 0) 0f else 1f }
        val heights = requireNotNull(syllableHeights(samples, 192f, 38f))
        assertEquals(30, heights.size)
        for (height in heights) assertEquals(.79f.pow(1.17f) * 38f * .86f, height, .001f)
    }

    @Test
    fun syllablesScaleToNarrowTracksAndRetainBothEndsOfTheEnvelope() {
        val levels = floatArrayOf(0f, 1f)
        assertEquals(1, syllableHeights(levels, 5f, 38f)!!.size)
        val wide = syllableHeights(levels, 320f, 38f)!!
        assertEquals(50, wide.size)
        assertEquals(4f, wide.first(), 0f)
        assertEquals(38f * .86f, wide.last(), .001f)
    }

    @Test
    fun smoothingIsBoundedByOneSampleAndTheEndOfTheRecording() {
        assertEquals(80, recordingLookahead(0, 80, 1_000, moving = true))
        assertEquals(40, recordingLookahead(880, 960, 1_000, moving = true))
        assertEquals(0, recordingLookahead(960, 1_000, 1_000, moving = true))
        assertEquals(0, recordingLookahead(80, 160, 600_000, moving = true))
    }

    @Test
    fun pauseReducedMotionScrubbingAndDiscontinuousSamplesCannotPredictPosition() {
        assertEquals(0, recordingLookahead(0, 80, 1_000, moving = false))
        assertEquals(0, recordingLookahead(0, 80, 0, moving = true))
        assertEquals(0, recordingLookahead(80, null, 1_000, moving = true))
        assertEquals(0, recordingLookahead(null, 80, 1_000, moving = true))
        assertEquals(0, recordingLookahead(80, 80, 1_000, moving = true))
        assertEquals(0, recordingLookahead(80, 800, 1_000, moving = true))
        assertEquals(0, recordingLookahead(800, 80, 1_000, moving = true))
    }
}
