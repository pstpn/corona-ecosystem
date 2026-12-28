package org.pstpn.corona

import java.nio.ByteBuffer
import org.junit.Assert.*
import org.junit.Test

class ScreenFramesTest {
    private class Picture(val value: Int) : AutoCloseable {
        var closed = false
        override fun close() {
            check(!closed)
            closed = true
        }
    }

    @Test
    fun lastStaticChangeSurvivesBackpressureAndAnEarlyFrameDeadline() {
        val mailbox = ScreenMailbox<Picture>()
        val callbacks = mutableMapOf<Runnable, Long>()
        var wakeups = 0
        fun next(now: Long, busy: Boolean = false) =
            mailbox.take(now, busy, { task, delay -> callbacks[task] = delay }) { wakeups++ }
        mailbox.replace(Picture(0))
        next(0)!!.use { assertEquals(0, it.value) }
        val changes = (1..200).map { Picture(it) }
        for (frame in changes) {
            mailbox.replace(frame)
            assertNull(next(20_000_000L, true))
        }
        assertTrue(changes.dropLast(1).all { it.closed })
        assertFalse(changes.last().closed)
        assertTrue(callbacks.isEmpty())
        // ACK arrives before the capture deadline. Arm one deferred wakeup.
        assertNull(next(40_000_000L))
        assertEquals(44L, callbacks.values.single())
        assertNull(next(41_000_000L))
        callbacks.keys.single().run()
        assertEquals(1, wakeups)
        next(84_000_000L)!!.use { assertSame(changes.last(), it) }
        assertTrue(changes.last().closed)
        assertNull(next(200_000_000L))
    }

    @Test
    fun rotationCancelsTheOldReaderAndResumesOnlyTheNewImage() {
        val mailbox = ScreenMailbox<Picture>()
        val tasks = mutableListOf<Runnable>()
        fun next(now: Long, busy: Boolean = false) =
            mailbox.take(now, busy, { task, _ -> tasks += task }) { fail("unexpected retry") }
        mailbox.replace(Picture(0))
        next(0)!!.close()
        val old = Picture(1)
        mailbox.replace(old)
        assertNull(next(2_000_000L))
        assertEquals(1, tasks.size)
        mailbox.clear { tasks.remove(it) }
        assertTrue(tasks.isEmpty())
        assertTrue(old.closed)
        val rotated = Picture(2)
        mailbox.replace(rotated)
        assertNull(next(200_000_000L, true))
        next(210_000_000L)!!.use { assertSame(rotated, it) }
        val last = Picture(3)
        mailbox.replace(last)
        mailbox.clear { tasks.remove(it) }
        assertTrue(last.closed)
        assertNull(next(400_000_000L))
    }

    private val pixels = ScreenPixels()

    @Test
    fun keepsTwelveFramesOnDifferentRefreshRates() {
        for (rate in listOf(24, 30, 50, 60, 75, 90, 120, 144)) {
            val clock = ScreenCadence()
            val times =
                (0 until 10 * rate)
                    .map { it * 1_000_000_000L / rate }
                    .filter { clock.take(it) }
            assertEquals("display rate $rate", 120, times.size)
            assertTrue(times.zipWithNext().all { (a, b) -> b - a >= 41_666_666L })
        }
    }

    @Test
    fun aSlowEncoderDoesNotCreateACatchUpBurst() {
        val clock = ScreenCadence()
        assertTrue(clock.take(0L))
        assertFalse(clock.take(40_000_000L))
        assertTrue(clock.take(1_000_000_000L))
        assertFalse(clock.take(1_000_000_001L))
        assertFalse(clock.take(1_050_000_000L))
        assertTrue(clock.take(1_083_333_334L))
        assertTrue(clock.take(1_240_000_000L))
        assertFalse(clock.take(1_250_000_000L))
    }

    @Test
    fun exceptionsRejectedPostsAndImmediateRepliesReleaseTheSlot() {
        val slot = ScreenFrameSlot()
        assertThrows(IllegalStateException::class.java) {
            slot.submit { error("Encoder failed") }
        }
        assertFalse(slot.busy)
        slot.submit { false }
        assertFalse(slot.busy)
        slot.submit { number ->
            assertTrue(slot.busy)
            assertTrue(slot.release(number))
            true
        }
        assertFalse(slot.busy)
    }

    @Test
    fun onlyTheCurrentReplyCanReleaseAFrame() {
        val slot = ScreenFrameSlot()
        var first = 0
        slot.submit { number ->
            first = number
            true
        }
        slot.submit { error("A second JPEG was queued before the reply") }
        assertTrue(slot.release(first))
        var second = 0
        slot.submit { number ->
            second = number
            true
        }
        assertFalse(slot.release(first))
        assertTrue(slot.busy)
        slot.cancel()
        assertFalse(slot.busy)
        val next = ScreenFrameSlot()
        next.submit { number ->
            assertNotEquals(second, number)
            true
        }
        assertFalse(next.release(second))
        assertTrue(next.busy)
    }

    @Test
    fun deliveryTimeoutFollowsTheGrantAcrossReaderChanges() {
        val grant = ScreenFrameSlot()
        var failures = 0
        fun send(): Int {
            var number = 0
            grant.submit {
                number = it
                true
            }
            assertTrue(grant.busy)
            return number
        }

        val first = send()
        grant.complete(first, true, grant) { failures++ }
        assertFalse(grant.busy)
        val beforeResize = send()
        grant.complete(first, false, grant) { failures++ }
        assertTrue(grant.busy)
        // A new reader on rotation shares the slot with the old one.
        grant.complete(beforeResize, false, grant) { failures++ }
        assertFalse(grant.busy)
        assertEquals(1, failures)

        // A new grant has a different slot even when the JS token is reused.
        val replacement = ScreenFrameSlot()
        replacement.submit { true }
        grant.complete(send(), false, replacement) { failures++ }
        assertFalse(grant.busy)
        assertTrue(replacement.busy)
        assertEquals(1, failures)
    }

    @Test
    fun contiguousFramesNeedNoCopy() {
        val source = ByteBuffer.allocateDirect(24)
        assertSame(source, pixels.read(source, 3, 2, 4, 12))
        assertSame(source, pixels.read(source, 6, 1, 4, 512))
    }

    @Test
    fun onlyVisiblePixelsAreReadAtAnyOffsetIncludingAnUnpaddedLastRow() {
        val expected = ByteArray(36) { (it + 1).toByte() }
        for (start in listOf(0, 1, 7)) {
            for (padding in listOf(0, 1, 8, 31)) {
                for (tail in setOf(0, padding)) {
                    val stride = 12 + padding
                    val end = start + 2 * stride + 12 + tail
                    val source = ByteBuffer.allocateDirect(end + 10)
                    repeat(3) { row ->
                        source.position(start + row * stride)
                        source.put(expected, row * 12, 12)
                    }
                    source.limit(end)
                    source.position(start)
                    val frame = pixels.read(source.asReadOnlyBuffer(), 3, 3, 4, stride)
                    assertEquals(36, frame.remaining())
                    assertArrayEquals(expected, ByteArray(36).also { frame.get(it) })
                }
            }
        }
    }

    @Test
    fun resizingReusesStorageWithoutExposingOldPixels() {
        val large = pixels.read(ByteBuffer.wrap(ByteArray(44) { 99 }), 3, 3, 4, 16)
        large.position(large.limit())
        val small = pixels.read(ByteBuffer.wrap(ByteArray(16) { 1 }), 1, 2, 4, 12)
        assertSame(large, small)
        assertEquals(8, small.remaining())
        assertArrayEquals(ByteArray(8) { 1 }, ByteArray(8).also { small.get(it) })
        val rotated = pixels.read(ByteBuffer.wrap(ByteArray(56) { 2 }), 4, 3, 4, 20)
        assertEquals(48, rotated.remaining())
        assertArrayEquals(ByteArray(48) { 2 }, ByteArray(48).also { rotated.get(it) })
    }

    @Test
    fun invalidLayoutsFailBeforeAnyCopyOrAllocation() {
        val source = ByteBuffer.allocate(64)
        source.position(2)
        source.limit(21)
        // Only 19 visible bytes are available, even though capacity is 64.
        assertThrows(IllegalArgumentException::class.java) { pixels.read(source, 2, 2, 4, 12) }
        assertThrows(IllegalArgumentException::class.java) { pixels.read(source, 5, 1, 4, 20) }
        assertThrows(IllegalArgumentException::class.java) { pixels.read(source, 2, 1, 4, 7) }
        assertThrows(IllegalArgumentException::class.java) { pixels.read(source, 1, 1, 3, 4) }
        assertThrows(IllegalArgumentException::class.java) { pixels.read(source, 0, 1, 4, 4) }
        assertThrows(IllegalArgumentException::class.java) { pixels.read(source, 1, 0, 4, 4) }
        assertThrows(IllegalArgumentException::class.java) {
            pixels.read(source, Int.MAX_VALUE, 1, 4, Int.MAX_VALUE)
        }
        assertThrows(IllegalArgumentException::class.java) {
            pixels.read(source, 1, Int.MAX_VALUE, 4, Int.MAX_VALUE)
        }
    }
}
