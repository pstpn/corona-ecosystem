package org.pstpn.corona

import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicInteger

/**
 * Preserve the 12 Hz presentation cadence even when the display refresh
 * period does not divide it (for example 30 or 90 Hz). A missed deadline
 * never creates a backlog or permits two immediate frames.
 */
internal class ScreenCadence {
    private val interval = 1_000_000_000L / 12
    private var next = 0L

    fun take(now: Long): Boolean {
        if (now < next) return false
        next =
            if (next == 0L || now - next >= interval) now + interval
            else maxOf(next + interval, now + interval / 2)
        return true
    }
}

/** One worker submits frames. The UI can acknowledge one before post() returns. */
internal class ScreenFrameSlot {
    private val current = AtomicInteger()
    val busy
        get() = current.get() != 0

    fun submit(post: (Int) -> Boolean) {
        val number = sequence.updateAndGet { if (it == Int.MAX_VALUE) 1 else it + 1 }
        if (!current.compareAndSet(0, number)) return
        var sent = false
        try {
            sent = post(number)
        } finally {
            if (!sent) release(number)
        }
    }

    fun release(number: Int): Boolean = current.compareAndSet(number, 0)

    fun cancel() {
        current.set(0)
    }

    private companion object {
        // A JS share token can be reused. ACKs need distinct IDs across grants.
        val sequence = AtomicInteger()
    }
}

/** Reused by one capture worker. The caller consumes the result before closing the image. */
internal class ScreenPixels {
    private var packed: ByteBuffer? = null

    fun read(
        source: ByteBuffer,
        width: Int,
        height: Int,
        pixelStride: Int,
        rowStride: Int,
    ): ByteBuffer {
        require(width > 0 && height > 0 && pixelStride == 4)
        require(width * 4L <= rowStride)
        val rowBytes = width * 4
        // Android only guarantees bytes through the last pixel of the last row.
        require((height - 1L) * rowStride + rowBytes <= source.remaining())
        val size = rowBytes * height
        if (rowStride == rowBytes || height == 1) {
            if (source.position() == 0 && source.remaining() == size) return source
            return source.slice().apply { limit(size) }
        }

        val result =
            packed?.takeIf { it.capacity() >= size }
                ?: ByteBuffer.allocateDirect(size).also { packed = it }
        result.clear()
        val rows = source.duplicate()
        val start = source.position()
        repeat(height) { y ->
            val offset = start + y * rowStride
            rows.limit(offset + rowBytes)
            rows.position(offset)
            result.put(rows)
        }
        result.flip()
        return result
    }
}
