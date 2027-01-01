package org.pstpn.corona

import org.junit.Assert.*
import org.junit.Test

class MessagePlacementTest {
    @Test
    fun actionsStayOnTheSideWithMoreSpace() {
        assertEquals(MessagePlacement(true, 380, 380), messagePlacement(385, 430, 506, 5))
        assertEquals(MessagePlacement(false, 85, 421), messagePlacement(36, 80, 506, 5))
        assertEquals(MessagePlacement(true, 221, 221), messagePlacement(226, 280, 506, 5))
    }

    @Test
    fun partialRowsAndKeyboardInsetsNeverProduceNegativeSpace() {
        assertEquals(MessagePlacement(false, 20, 200), messagePlacement(-90, 15, 220, 5))
        assertEquals(MessagePlacement(true, 191, 191), messagePlacement(196, 410, 220, 5))
        assertEquals(0, messagePlacement(-80, 270, 200, 8).room)
        assertEquals(0, messagePlacement(0, 0, 0, 6).room)
    }
}
