package org.pstpn.corona

import kotlinx.coroutines.Job
import org.junit.Assert.*
import org.junit.Test

class SpaceNavigationTest {
    private val first = SpaceTarget(1, "Afterglow")
    private val second = SpaceTarget(2, "Weekend club")

    @Test
    fun returningAFileRequiresTheSameSessionTabAndUninterruptedAddress() {
        val service = Service("https://example.org")
        val path = "/spaces/1/files?room=7"
        val navigation = SpaceNavigation()
        fun target() = UploadTarget(service, Destination.Chat, path, navigation.addressVersion)
        val selected = target()
        assertEquals(selected, target())
        assertNotEquals(selected, target().copy(source = Destination.Drive))
        assertNotEquals(selected, target().copy(service = Service(service.origin)))
        assertNotEquals(selected, target().copy(path = "/spaces/1/files?room=8"))
        navigation.begin(second)
        navigation.cancel()
        assertNotEquals(selected, target())
    }

    @Test
    fun backgroundRefreshCannotAdoptASelectionOrOverrideANewerOne() {
        val navigation = SpaceNavigation()
        val background = checkNotNull(navigation.begin())
        val oldJob = Job()
        val old = checkNotNull(navigation.begin(first, oldJob))
        assertNull(navigation.begin())
        assertFalse(navigation.finish(background))
        val latest = checkNotNull(navigation.begin(second, Job()))
        assertTrue(oldJob.isCancelled)
        assertFalse(navigation.finish(old, error = true))
        assertEquals(second, navigation.pending)
        assertNull(navigation.failed)
        assertTrue(navigation.finish(latest))
        assertNull(navigation.pending)
        assertFalse(navigation.finish(latest))
    }

    @Test
    fun cancelAndRetryOfSameRoomRejectsTheFirstResponse() {
        val navigation = SpaceNavigation()
        val job = Job()
        val old = checkNotNull(navigation.begin(first, job))
        navigation.cancel()
        assertNull(navigation.pending)
        assertTrue(job.isCancelled)
        val current = checkNotNull(navigation.begin(first))
        assertFalse(navigation.current(old))
        assertFalse(navigation.finish(old))
        assertTrue(navigation.current(current))
        assertTrue(navigation.finish(current, error = true))
        assertEquals(first, navigation.failed)
        val retry = checkNotNull(navigation.begin(navigation.failed))
        assertNull(navigation.failed)
        navigation.reset()
        assertFalse(navigation.finish(retry))
        assertNull(navigation.pending)
    }

    @Test
    fun aPreviousSendCannotResumeAfterASwitchWasCancelledOrReversed() {
        val navigation = SpaceNavigation()
        val previous = navigation.addressVersion
        assertTrue(navigation.permitsSend(previous))
        navigation.begin(second)
        assertFalse(navigation.permitsSend(previous))
        navigation.cancel()
        assertFalse(navigation.permitsSend(previous))
        val next = navigation.addressVersion
        assertTrue(navigation.permitsSend(next))
        navigation.changeAddress()
        navigation.changeAddress()
        assertFalse(navigation.permitsSend(next))
        assertTrue(navigation.permitsSend(navigation.addressVersion))
    }

    @Test
    fun cancelledSwitchLeavesTextAndQuoteInTheirOriginalRoom() {
        val navigation = SpaceNavigation()
        val history = ChatHistory()
        history.selectRoom(9, first.id)
        val original = history.draft
        original.text = "After sunset"
        original.reply = Reply(12, "Iris", "When?")
        val attempt = checkNotNull(navigation.begin(second))
        navigation.cancel()
        if (navigation.finish(attempt)) history.selectRoom(9, second.id)
        assertSame(original, history.draft)
        history.selectRoom(9, second.id)
        assertTrue(history.draft.empty)
        history.selectRoom(9, first.id)
        assertEquals("After sunset", history.draft.text)
        assertEquals(12L, history.draft.startSend()?.replyId)
        history.clear()
        history.selectRoom(9, first.id)
        assertTrue(history.draft.empty)
    }
}
