package org.pstpn.corona

import org.junit.Assert.*
import org.junit.Test

class ReadingPositionTest {
    @Test
    fun readReceiptsAreMonotonicAndScopedToAMembership() {
        val history = ChatHistory()
        val first = ChannelAddress(1, 7)
        val second = ChannelAddress(2, 7)
        history.acknowledge(first, 90)
        history.acknowledge(first, 50)
        assertEquals(90L, history.readThrough(first))
        assertEquals(0L, history.readThrough(second))
        history.acknowledge(second, 30)
        history.retain(setOf(2L))
        assertEquals(0L, history.readThrough(first))
        assertEquals(30L, history.readThrough(second))
        history.clear()
        assertEquals(0L, history.readThrough(second))
    }

    @Test
    fun anOldAnchorNeedsOnlyOnePageAndRestoresItsPixelOffset() {
        val history = ChatHistory()
        history.selectRoom(7, 1)
        history.reading.apply {
            following = false
            message = 70
            offset = 42
            newest = 99
        }
        history.selectRoom(7, 2)
        assertTrue(history.reading.following)
        assertNull(history.reading.message)
        history.selectRoom(8, 1)
        assertNull(history.reading.message)
        history.selectRoom(7, 1)
        val restored = history.reading
        assertEquals(42, restored.offset)
        assertEquals(99L, restored.newest)
        assertEquals(71L, restored.pageBefore(100_000, more = true))
        assertNull(restored.pageBefore(70, more = true))
        assertNull(restored.pageBefore(71, more = false))
        assertNull(restored.pageBefore(null, more = false))
        assertEquals(1, restored.reverseIndex(listOf(60L, 70L, 90L)) { it })
        assertEquals(0, restored.reverseIndex(listOf(60L, 70L)) { it })
    }

    @Test
    fun aDeletedAnchorUsesTheNearestOlderPostAndFollowingDiscardsTheOldPosition() {
        val position = ReadingPosition()
        position.following = false
        position.message = 70
        assertEquals(2, position.reverseIndex(listOf(60L, 65L, 80L, 90L)) { it })
        assertEquals(1, position.reverseIndex(listOf(80L, 90L)) { it })
        assertEquals(0, position.reverseIndex(emptyList<Long>()) { it })
        position.following = true
        assertNull(position.pageBefore(100_000, more = true))
        assertEquals(0, position.reverseIndex(listOf(60L, 70L, 90L)) { it })
    }

    @Test
    fun losingMembershipOrLoggingOutCannotRestoreADraftOrAnchor() {
        val history = ChatHistory()
        for (space in 1L..2L) {
            history.selectRoom(7, space)
            history.reading.following = false
            history.reading.message = space * 10
            history.draft.text = "Private to $space"
        }
        history.selectRoom(9, 3)
        history.retain(setOf(2L, 3L))
        history.selectRoom(7, 1)
        assertNull(history.reading.message)
        assertTrue(history.draft.empty)
        history.selectRoom(7, 2)
        assertEquals(20L, history.reading.message)
        assertEquals("Private to 2", history.draft.text)
        history.clear()
        history.selectRoom(7, 2)
        assertNull(history.reading.message)
        assertTrue(history.draft.empty)
    }
}
