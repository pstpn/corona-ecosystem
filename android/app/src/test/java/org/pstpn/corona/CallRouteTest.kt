package org.pstpn.corona

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallRouteTest {
    private val room = "/spaces/3/rooms/9/call"

    @Test
    fun aChatBehindAModalOrAnExpandedCallIsNotActive() {
        val chat = Destination.Chat
        assertNull(activeDestination(chat, covered = true, inCall = false, minimized = false))
        assertNull(activeDestination(chat, covered = false, inCall = true, minimized = false))
        assertNull(activeDestination(chat, covered = true, inCall = true, minimized = true))
        assertEquals(chat, activeDestination(chat, covered = false, inCall = true, minimized = true))
        assertEquals(chat, activeDestination(chat, covered = false, inCall = false, minimized = false))
    }

    @Test
    fun onlyTheSameSpaceAndRoomCanRestore() {
        assertEquals(CallEntry.Restore, resolveCallEntry(room, room))
        assertEquals(CallEntry.Unavailable, resolveCallEntry(room, "/spaces/3/rooms/90/call"))
        assertEquals(CallEntry.Unavailable, resolveCallEntry(room, "/spaces/13/rooms/9/call"))
    }

    @Test
    fun switchingSpacesOnlyAllowsReturningToAnExistingCall() {
        assertEquals(CallEntry.Unavailable, resolveCallEntry(null, room, switching = true))
        assertEquals(CallEntry.Restore, resolveCallEntry(room, room, switching = true))
    }

    @Test
    fun onlyTheSameChatOmitsTheCallLabel() {
        assertNull(returnLabel(room, "#general", room, "Afterglow"))
        assertEquals(
            "Afterglow · #general",
            returnLabel(room, "#general", "/spaces/13/rooms/9/call", "Afterglow"),
        )
        assertEquals(
            "Afterglow · #general",
            returnLabel(room, "Afterglow · #general", null, "Afterglow"),
        )
        assertEquals("Iris Song", returnLabel(room, "Iris Song", null, "Iris Song"))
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
