package org.pstpn.corona

import org.junit.Assert.assertEquals
import org.junit.Test

class CallRouteTest {
    private val room = "/spaces/3/rooms/9/call"

    @Test
    fun onlyTheSameSpaceAndRoomCanRestore() {
        assertEquals(CallEntry.Restore, resolveCallEntry(room, room))
        assertEquals(CallEntry.Unavailable, resolveCallEntry(room, "/spaces/3/rooms/90/call"))
        assertEquals(CallEntry.Unavailable, resolveCallEntry(room, "/spaces/13/rooms/9/call"))
    }

    @Test
    fun aRoomCanOpenWhenNoLocalCallIsActive() {
        assertEquals(CallEntry.Open, resolveCallEntry(null, room))
    }

    @Test
    fun pausingAConversationPreventsANewCallButCannotHideTheCurrentOne() {
        assertEquals(CallEntry.Unavailable, resolveCallEntry(null, room, paused = true))
        assertEquals(CallEntry.Restore, resolveCallEntry(room, room, paused = true))
    }
}
