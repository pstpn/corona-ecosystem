package org.pstpn.corona

import org.junit.Assert.*
import org.junit.Test

class CinemaTickTest {
    @Test
    fun clockAgreesWithAppleAndRejectsBadPackets() {
        val frame = byteArrayOf(1, 1, 0, 0, 4, -30, 0, 0, 35, 40)
        val tick = CinemaTick(1250, 9000, true)
        assertArrayEquals(frame, tick.encode())
        assertEquals(tick, CinemaTick.decode(frame))
        assertEquals(false, CinemaTick.decode(frame.clone().apply { set(1, 0) })?.playing)
        assertNull(CinemaTick.decode(frame.take(9).toByteArray()))
        assertNull(CinemaTick.decode(frame.clone().apply { set(1, 2) }))
        assertNull(CinemaTick.decode(CinemaTick(9999, 9000, false).encode()))
        assertNull(CinemaTick.decode(CinemaTick(-1, 9000, false).encode()))
    }
}
