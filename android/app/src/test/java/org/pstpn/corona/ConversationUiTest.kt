package org.pstpn.corona

import org.junit.Assert.*
import org.junit.Test

class ConversationUiTest {
    @Test
    fun aSlowReceiptCannotFollowTheTailAfterTheReaderMoves() {
        val reading = ReadingPosition().apply {
            message = 80
            offset = 12
        }
        val anchor = reading.anchor()
        assertTrue(anchor.unchanged(reading))
        reading.offset = 15
        assertFalse(anchor.unchanged(reading))
        reading.offset = 12
        reading.message = 81
        assertFalse(anchor.unchanged(reading))
        val other = ReadingPosition().apply {
            message = 80
            offset = 12
        }
        assertFalse(anchor.unchanged(other))
    }

    @Test
    fun conversationSidesAndLabelsDoNotConfuseIntegrationsWithTheAuthor() {
        assertTrue(ownPost(5, 5, ""))
        assertFalse(ownPost(5, 6, ""))
        assertFalse(ownPost(5, 5, "webhook"))
        assertFalse(ownPost(0, 0, ""))
        assertTrue(showAuthor(mine = false, direct = false, continued = false))
        assertFalse(showAuthor(mine = false, direct = false, continued = true))
        assertFalse(showAuthor(mine = false, direct = true, continued = false))
        assertFalse(showAuthor(mine = true, direct = false, continued = false))
    }

    @Test
    fun onlyARecentSingleAppendGetsAnEntrance() {
        for (update in HistoryUpdate.entries) {
            val live = update == HistoryUpdate.Current || update == HistoryUpdate.Newer
            assertEquals(live, isSingleArrival(update, true, 40L, 40L, 49L))
            assertEquals(live, isSingleArrival(update, true, null, null, 49L))
            assertFalse(isSingleArrival(update, false, null, null, 1L))
            assertFalse(isSingleArrival(update, true, 40L, 41L, 49L))
            assertFalse(isSingleArrival(update, true, 49L, 40L, 49L))
            assertFalse(isSingleArrival(update, true, 49L, 30L, 40L))
            assertFalse(isSingleArrival(update, true, 49L, null, null))
        }
    }

    @Test
    fun messageOwnershipAndExternalSourcesControlTheAvailableActions() {
        val own = MessageRights(edit = true, remove = true)
        val remove = MessageRights(edit = false, remove = true)
        val neither = MessageRights(edit = false, remove = false)
        assertEquals(own, messageRights(7, 7, false, null, "yes"))
        assertEquals(own, messageRights(7, 7, true, "", "yes"))
        assertEquals(remove, messageRights(7, 7, true, "integration", "yes"))
        assertEquals(remove, messageRights(7, 7, false, null, "yes", paused = true))
        assertEquals(remove, messageRights(7, 7, false, null, "   "))
        assertEquals(remove, messageRights(7, 8, true, null, "yes"))
        assertEquals(neither, messageRights(7, 8, false, null, "yes"))
        assertEquals(neither, messageRights(0, 0, false, "", "yes"))
    }

    @Test
    fun namedContactsDoNotRepeatTheRingHintButGroupAndServerWarningsStay() {
        assertNull(callInvitationHint(true, direct = true, contactVisible = true))
        assertEquals(
            "Only your contact will ring.",
            callInvitationHint(true, direct = true, contactVisible = false),
        )
        assertEquals(
            "Join quietly or invite someone to ring them.",
            callInvitationHint(true, direct = false, contactVisible = true),
        )
        for (direct in listOf(true, false)) {
            assertEquals(
                "Others must join from Calls. Update the server to ring them.",
                callInvitationHint(false, direct, contactVisible = true),
            )
            assertNull(callInvitationHint(null, direct, contactVisible = false))
        }
    }

    @Test
    fun avatarsKeepWholeInitialsWhenTextIsLarge() {
        assertEquals("АП", initials("  алексей   петров ", single = false))
        assertEquals("А", initials("алексей петров", single = true))
        assertEquals("📷A", initials("📷 Alex", single = false))
    }

    @Test
    fun authorLabelsChangeOnlyForTimeOrIdentityBoundaries() {
        assertTrue(sameMessageSeries(179_999, true, true))
        assertFalse(sameMessageSeries(180_000, true, true))
        assertFalse(sameMessageSeries(-1, true, true))
        assertFalse(sameMessageSeries(1, false, true))
        assertFalse(sameMessageSeries(1, true, false))
    }

    @Test
    fun aReversedReplySwipeCanAlwaysBeCancelled() {
        assertFalse(commitsDrag(56f, -225f, 56f, 1f))
        assertTrue(commitsDrag(56f, 0f, 56f, 1f))
        assertTrue(commitsDrag(32f, 840f, 56f, 1f))
        assertFalse(commitsDrag(14f, 840f, 56f, 1f))
    }

    @Test
    fun editingPreservesFiltersAndLimitsWholeCodePoints() {
        val input = SearchQuery(kind = SearchKind.File, related = false).edit("📷".repeat(181))
        assertEquals("📷".repeat(180), input.text)
        assertEquals("file", input.kind.wire)
        assertFalse(input.related)
        assertTrue(input.filtered)
        assertTrue(input.edit("").filtered)
        assertEquals(input.text, input.resetFilters().text)
        assertFalse(input.resetFilters().filtered)
        assertFalse(SearchQuery().filtered)
        assertEquals(
            listOf("all", "message", "file", "event", "person", "channel"),
            SearchKind.entries.map { it.wire },
        )
    }
}
