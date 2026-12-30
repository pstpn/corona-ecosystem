package org.pstpn.corona

import org.junit.Assert.*
import org.junit.Test

class CinemaTickTest {
    @Test
    fun reconnectingAViewerWaitsForANewClockEvenAfterSubscriptionSucceeds() {
        val session = CinemaSession()
        session.look()
        session.join()
        session.connected(host = false)
        assertFalse(session.waitingForClock)
        session.expanded = true
        session.update(26_400, true)
        session.clockStalled()
        assertTrue(session.waitingForClock)
        session.recover()
        assertTrue(session.canRetry(IllegalStateException()))
        assertFalse(session.canRetry(SecurityException()))
        session.connected(host = false)
        assertFalse(session.canRetry(IllegalStateException()))
        assertTrue(session.waitingForClock)
        assertTrue(session.expanded)
        assertEquals(26_400, session.position)
        session.update(-1, false)
        assertTrue(session.waitingForClock)
        session.update(26_800, false)
        assertFalse(session.waitingForClock)
        assertFalse(session.playing)
        assertEquals(26_800, session.position)
    }

    @Test
    fun aReconnectKeepsTheMovieExpandedWithoutResumingAPausedHost() {
        val session = CinemaSession()
        session.look()
        session.connected(host = true)
        assertTrue(session.playing)
        session.expanded = true
        session.update(48_550, false)
        session.recover()
        session.update(0, true)
        assertEquals(CinemaPhase.Recovering, session.phase)
        assertEquals(48_550, session.position)
        assertTrue(session.expanded)
        session.connected(host = true)
        assertEquals(CinemaPhase.Live, session.phase)
        assertTrue(session.expanded)
        assertFalse(session.playing)
    }

    @Test
    fun aViewerCanWaitAndRetryWithoutLosingTheOriginalPosition() {
        val session = CinemaSession()
        session.look()
        session.join()
        session.connected(host = false)
        assertFalse(session.playing)
        session.update(100_200, true)
        session.expanded = true
        session.recover()
        session.timeout()
        session.connected(host = false)
        assertEquals(CinemaPhase.Interrupted, session.phase)
        assertTrue(session.expanded)
        session.recover()
        session.connected(host = false)
        assertEquals(CinemaPhase.Live, session.phase)
        assertEquals(100_200, session.position)
        assertTrue(session.expanded)
        session.expanded = false
        session.recover()
        session.connected(host = false)
        assertFalse(session.expanded)
        session.fail()
        session.connected(host = false)
        assertEquals(CinemaPhase.Failed, session.phase)
    }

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
