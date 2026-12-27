package org.pstpn.corona

import java.nio.ByteBuffer
import org.junit.Assert.*
import org.junit.Test

class ScreenFramesTest {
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
