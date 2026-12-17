package org.pstpn.corona

import org.junit.Assert.*
import org.junit.Test

class MessageDraftTest {
    @Test
    fun switchingChannelsKeepsRepliesSeparateAndLogoutClearsThem() {
        val drafts = ChannelDrafts()
        drafts.switchTo(1)
        drafts.current.text = "I can bring the tripod"
        drafts.current.reply = Reply(8, "Sam", "What do we need?")
        drafts.switchTo(2)
        assertTrue(drafts.current.empty)
        drafts.current.text = "See you at six"
        drafts.switchTo(1)
        assertEquals(8L, drafts.current.reply?.id)
        assertEquals("I can bring the tripod", drafts.current.text)
        drafts.clear()
        for (room in 1L..2L) {
            drafts.switchTo(room)
            assertTrue(drafts.current.empty)
        }
    }

    @Test
    fun aLateResponseDoesNotClearAnotherChannel() {
        val drafts = ChannelDrafts()
        drafts.switchTo(12)
        val old = drafts.current
        old.text = "Same text"
        val pending = checkNotNull(old.startSend())
        assertNull(old.startSend())
        drafts.switchTo(34)
        drafts.current.text = "Same text"
        old.finishSend(pending, delivered = true)
        assertEquals("Same text", drafts.current.text)
        drafts.switchTo(12)
        assertTrue(drafts.current.empty)
    }

    @Test
    fun onlyAnUnchangedRetryReusesTheClientId() {
        val draft = MessageDraft()
        draft.text = "First"
        val first = checkNotNull(draft.startSend())
        draft.finishSend(first, delivered = false)
        val retry = checkNotNull(draft.startSend())
        assertEquals(first.clientId, retry.clientId)
        draft.finishSend(retry, delivered = false)
        draft.reply = Reply(5, "Tess", "Which photo?")
        val changed = checkNotNull(draft.startSend())
        assertNotEquals(first.clientId, changed.clientId)
        draft.text = "Second"
        draft.finishSend(changed, delivered = true)
        assertEquals("Second", draft.text)
    }

    @Test
    fun limitMatchesServerUnicodeCodePoints() {
        val draft = MessageDraft()
        draft.text = "  \n"
        assertNull(draft.startSend())
        draft.text = "📷".repeat(8000)
        assertTrue(draft.canSend)
        draft.text += "!"
        assertTrue(draft.tooLong)
        assertNull(draft.startSend())
    }
}
