package org.pstpn.corona

import java.util.UUID
import org.junit.Assert.*
import org.junit.Test

class NotificationRouteTest {
    private val id = UUID.randomUUID().toString()
    private val ring =
        mapOf(
            "kind" to "ring",
            "id" to id,
            "room" to "9",
            "space" to "3",
            "device" to "this-install",
            "expires" to "5000",
        )

    @Test
    fun onlyCurrentInstallCanAnswer() {
        val route = NotificationRoute.parse(ring, "this-install", 4999L)
        assertEquals("/spaces/3/rooms/9/call", route?.path)
        assertEquals(id, route?.id)
        assertNull(NotificationRoute.parse(ring, "another-install", 4999L))
        assertNull(NotificationRoute.parse(ring, "this-install", 5000L))
        assertNull(NotificationRoute.parse(ring - "id", "this-install", 4000L))
        assertNull(NotificationRoute.parse(ring + ("space" to "-1"), "this-install", 4000L))
        assertNull(NotificationRoute.parse(ring + ("kind" to "other"), "this-install", 4000L))
    }

    @Test
    fun cancellationStillRemovesAnExpiredRing() {
        assertEquals(
            "end",
            NotificationRoute.parse(ring + ("kind" to "end"), "this-install", 8000L)?.kind,
        )
    }

    @Test
    fun messageCannotMasqueradeAsAnInvitation() {
        val message = ring + ("kind" to "message")
        assertNull(NotificationRoute.parse(message, "this-install", 4000L))
        assertNotNull(NotificationRoute.parse(message - "id", "this-install", 4000L))
    }
}
