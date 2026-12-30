package org.pstpn.corona

import org.junit.Assert.*
import org.junit.Test

class PlaybackFeedbackTest {
    @Test
    fun tappingAgainReversesFromTheVisibleShapeAndCancelsTheBreath() {
        for (elapsed in listOf(80f, 220f)) {
            val feedback = PlaybackFeedback(false, motion = true)
            assertEquals(292, feedback.change(true))
            assertEquals(1f, feedback.breath, 0f)
            feedback.frame(elapsed)
            val forward = feedback.shape
            assertTrue(forward > 0f && forward < 1f)
            assertTrue(feedback.breath > 1f && feedback.breath <= 1.11f)
            assertEquals(240, feedback.change(false))
            assertEquals(forward, feedback.shape, 0f)
            assertEquals(1f, feedback.breath, 0f)
            feedback.frame(elapsed)
            val backward = feedback.shape
            assertTrue(backward > 0f && backward < forward)
            assertEquals(292, feedback.change(true))
            assertEquals(backward, feedback.shape, 0f)
            assertEquals(1f, feedback.breath, 0f)
        }
    }

    @Test
    fun progressUpdatesAndRemountingAnActiveRecordingNeverRepeatTheBreath() {
        val feedback = PlaybackFeedback(false, motion = true)
        feedback.change(true)
        feedback.frame(220f)
        val breath = feedback.breath
        assertEquals(0, feedback.change(true))
        assertEquals(breath, feedback.breath, 0f)
        val remounted = PlaybackFeedback(true, motion = true)
        assertEquals(0, remounted.change(true))
        assertEquals(1f, remounted.shape, 0f)
        assertEquals(1f, remounted.breath, 0f)
    }

    @Test
    fun cancelBeforeStartAndSwitchingRecordingsLeaveTheNewGlyphIdle() {
        val first = PlaybackFeedback(false, motion = true)
        first.change(true)
        first.frame(80f)
        val second = PlaybackFeedback(false, motion = true)
        first.frame(292f)
        assertEquals(0, second.change(false))
        assertEquals(0f, second.shape, 0f)
        assertEquals(1f, second.breath, 0f)
        assertEquals(1f, second.scale, 0f)
        assertFalse(second.pressed)
    }

    @Test
    fun completionRestoresPlayAfterTheTwoTimelinesFinishIndependently() {
        val feedback = PlaybackFeedback(false, motion = true)
        feedback.change(true)
        feedback.frame(240f)
        assertEquals(1f, feedback.shape, 0f)
        assertTrue(feedback.breath > 1f)
        feedback.frame(292f)
        assertEquals(1f, feedback.breath, 0f)
        assertEquals(240, feedback.change(false))
        feedback.frame(240f)
        assertEquals(0f, feedback.shape, 0f)
        assertEquals(1f, feedback.breath, 0f)
    }

    @Test
    fun reducedMotionImmediatelyShowsOnlyConfirmedPlayback() {
        val feedback = PlaybackFeedback(false, motion = false)
        for (playing in listOf(true, false, true, false)) {
            assertEquals(0, feedback.change(playing))
            assertEquals(if (playing) 1f else 0f, feedback.shape, 0f)
            assertEquals(1f, feedback.breath, 0f)
            assertEquals(1f, feedback.scale, 0f)
        }
    }

    @Test
    fun onlyAConfirmedStartBreathesWithThePeakAtFortyTwoPercent() {
        val feedback = PlaybackFeedback(false, motion = true)
        val duration = feedback.change(true)
        feedback.frame(duration * .42f)
        assertEquals(1.11f, feedback.breath, .00001f)
        assertTrue(playbackBreath(.21f) < feedback.breath)
        assertTrue(playbackBreath(.71f) < feedback.breath)
        feedback.change(false)
        feedback.frame(120f)
        assertEquals(1f, feedback.breath, 0f)
    }

    @Test
    fun pressHasOneMinimumAndCanRestartMidReboundWithoutJumping() {
        assertEquals(205, PlaybackPressMillis)
        assertEquals(1f, playbackPressScale(0f), 0f)
        assertEquals(.944f, playbackPressScale(.32f), 0f)
        assertEquals(1f, playbackPressScale(1f), 0f)
        val rebound = playbackPressScale(.7f)
        assertTrue(rebound > .944f && rebound < 1f)
        assertEquals(rebound, playbackPressScale(0f, rebound), 0f)
        assertEquals(.944f, playbackPressScale(.32f, rebound), 0f)
        assertEquals(1f, playbackPressScale(1f, rebound), 0f)
    }
}
