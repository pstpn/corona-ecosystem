package org.pstpn.corona

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import org.junit.Assert.*
import org.junit.Test

class ChatMotionTest {
    @Test
    fun aMostlyVerticalStartCannotTurnIntoAReplyHalfwayThroughScrolling() {
        val drag = ReplyDrag(0f, 46f, 8f, 1f)
        assertFalse(drag.move(5f, 3f, 100))
        assertFalse(drag.move(11f, 12f, 110))
        assertTrue(drag.vertical)
        assertFalse(drag.move(80f, 42f, 120))
        assertFalse(drag.commits(130))
        assertEquals(0f, drag.distance, 0f)
    }

    @Test
    fun aSecondDragCatchesTheVisiblePositionAndCanReverseOrFlick() {
        for (sign in listOf(-1f, 1f)) {
            val drag = ReplyDrag(sign * 39f, 46f, 8f, 1f)
            assertTrue(drag.move(sign * 10f, 2f, 100))
            assertEquals(sign * 41f, drag.distance, .01f)
            assertTrue(drag.move(sign * 34f, 14f, 110))
            assertTrue(drag.commits(115))
            drag.move(sign * 24f, 10f, 120)
            assertFalse(drag.commits(125))
            val flick = ReplyDrag(0f, 46f, 8f, 1f)
            flick.move(sign * 12f, 0f, 200)
            flick.move(sign * 32f, 0f, 210)
            assertTrue(flick.commits(212))
            assertFalse(flick.commits(300))
        }
    }

    @Test
    fun bothSidesCanPullTowardsTheCenterOrReverseToCancel() {
        for (side in listOf(-1f, 1f)) {
            assertTrue(commitsReply(0f, side * 56, 0f, 56f, 1f))
            assertTrue(commitsReply(0f, side * 27, side * 790, 56f, 1f))
            assertFalse(commitsReply(0f, side * 66, -side * 260, 56f, 1f))
            assertFalse(commitsReply(side * 80, side * 62, 0f, 56f, 1f))
            assertFalse(commitsReply(0f, side * 8, side * 1_000, 56f, 1f))
        }
    }

    @Test
    fun grabbingAResistedReplyPreservesTheCurrentPixel() {
        for (density in listOf(1f, 1.5f, 3f)) {
            val threshold = 56f * density
            for (raw in listOf(0f, 20f, 55f, 56f, 57f, 96f, 140f)) {
                val distance = replyDistance(raw * density, threshold)
                val caught = replyTravel(distance, threshold)
                assertEquals(distance, replyDistance(caught, threshold), .001f)
                assertEquals(raw * density, caught, .001f)
            }
            assertEquals(0f, replyDistance(-10f, threshold), 0f)
            assertTrue(replyDistance(threshold * 2f, threshold) < threshold * 1.25f)
        }
    }

    @Test
    fun anOldSpringCannotCloseANewQuoteAndCancellationNeverEditsTheDraft() {
        val draft = MessageDraft().apply { text = "Keep this" }
        val first = Reply(7, "Mira", "When?")
        val next = Reply(8, "Sam", "Where?")
        val pull = ReplyPull()
        pull.drag(first, .4f)
        assertEquals(.4f, pull.fraction, 0f)
        pull.drag(next, 1.3f)
        pull.settle(first.id, 0f)
        assertEquals(next, pull.quote)
        assertEquals(1f, pull.fraction, 0f)
        pull.settle(next.id, -.01f)
        assertNull(pull.quote)
        assertEquals(0f, pull.fraction, 0f)
        assertNull(draft.reply)
        assertEquals("Keep this", draft.text)
    }

    @Test
    fun onlyAChangedReactionGetsAnImpulse() {
        val changes = ReactionChanges()
        val first = mapOf("👍" to ReactionMark(1, false), "🔥" to ReactionMark(2, true))
        assertNull(changes.changed(first))
        changes.record(first)
        assertNull(changes.changed(first.toList().reversed().toMap()))
        val added = first + ("❤️" to ReactionMark(1, true))
        assertEquals("❤️", changes.changed(added))
        changes.record(added)
        assertNull(changes.changed(added))
        assertEquals("🔥", changes.changed(added + ("🔥" to ReactionMark(3, true))))
        assertEquals("👍", changes.changed(added + ("👍" to ReactionMark(1, true))))
        assertNull(changes.changed(emptyMap()))
        changes.record(emptyMap())
        assertEquals("👍", changes.changed(mapOf("👍" to ReactionMark(1, false))))
    }

    @Test
    fun sixRaysHaveOnePeakAndNoPersistentTransform() {
        assertEquals(286, RaysMillis)
        assertEquals(0f, rayStrength(0f), 0f)
        assertEquals(1f, rayStrength(.38f), 0f)
        assertEquals(0f, rayStrength(1f), 0f)
        for (i in 0 until 100) {
            val before = rayStrength(i / 100f)
            val after = rayStrength((i + 1) / 100f)
            assertTrue(if (i < 38) before < after else before > after)
        }
    }

    @Test
    fun aChangedCountAloneNeverRepeatsMySparks() {
        val mine = ReactionMark(2, true)
        val other = ReactionMark(1, false)
        assertEquals(ReactionEffect.Add, reactionEffect(other, mine))
        assertEquals(ReactionEffect.Remove, reactionEffect(mine, other))
        assertEquals(ReactionEffect.More, reactionEffect(mine, mine.copy(count = 3)))
        assertEquals(ReactionEffect.Fewer, reactionEffect(mine, mine.copy(count = 1)))
        val changes = ReactionChanges()
        val first = mapOf("❤️" to mine)
        assertNull(changes.effect(first))
        changes.record(first)
        assertNull(changes.effect(first))
    }

    @Test
    fun sendConfirmationContinuesFromPendingTimeAndEditingSettlesAfterItsBounce() {
        assertEquals(232, SendMillis)
        assertEquals(0f, sendProgress(null, 80), 0f)
        assertEquals(.5f, sendProgress(1_000, 1_116), 0f)
        assertEquals(1f, sendProgress(1_000, 2_000), 0f)
        assertEquals(303, EditMillis)
        assertEquals(.9f, editScale(0f), .00001f)
        assertEquals(1.025f, editScale(.64f), .00001f)
        assertEquals(1f, editScale(1f), .00001f)
    }

    @Test
    fun rotationFollowsEachPhysicalSwipeAndStopsAtThreeDegrees() {
        assertEquals(0f, replyRotation(0f, 46f), 0f)
        for (direction in listOf(-1f, 1f)) {
            assertEquals(1.5f * direction, replyRotation(23f * direction, 46f), 0f)
            assertEquals(3f * direction, replyRotation(90f * direction, 46f), 0f)
        }
    }

    @Test
    fun sourceStripFitsAboveTheComposerAndCanFlipAtTheTop() {
        val bottom = Rect(20f, 600f, 68f, 648f)
        val screen = IntSize(360, 720)
        val strip = IntSize(320, 64)
        assertEquals(IntOffset(20, 528), attachmentLocation(bottom, screen, strip, 8, LayoutDirection.Ltr))
        val top = Rect(292f, 20f, 340f, 68f)
        assertEquals(IntOffset(20, 76), attachmentLocation(top, screen, strip, 8, LayoutDirection.Rtl))
        assertEquals(IntOffset.Zero, attachmentLocation(top, screen, screen, 8, LayoutDirection.Ltr))
    }

    @Test
    fun callSurfaceLandsOnTheHeader() {
        assertEquals(225, CallFoldMillis)
        assertEquals(1f, foldScale(360f, 320f, 0f), 0f)
        assertEquals(320f, 360f * foldScale(360f, 320f, 1f), .001f)
        assertEquals(48f, 720f * foldScale(720f, 48f, 1f), .001f)
        assertEquals(1f, foldScale(0f, 48f, .5f), 0f)
        assertEquals(320f / 360f, callFoldLimit(360f, 720f, Rect(20f, 0f, 340f, 48f)), .001f)
        assertEquals(.3f, callFoldLimit(700f, 160f, Rect(0f, 0f, 140f, 48f)), .001f)
        assertEquals(1f, callFoldLimit(0f, 0f, Rect.Zero), 0f)
        assertEquals(248, PhotoMillis)
    }

    @Test
    fun cameraAvailabilityAndMeasuredLabelsDetermineTheSourceLayout() {
        // The sheet has 20 dp horizontal padding on each side.
        assertTrue(attachmentTilesFit(393f - 40f, 90f, 3, 1f))
        assertTrue(attachmentTilesFit(320f - 40f, 110f, 2, 1f))
        assertFalse(attachmentTilesFit(320f - 40f, 90f, 3, 1f))
        assertFalse(attachmentTilesFit(393f - 40f, 130f, 3, 1f))
        assertFalse(attachmentTilesFit(700f, 120f, 3, 1.6f))
    }
}
