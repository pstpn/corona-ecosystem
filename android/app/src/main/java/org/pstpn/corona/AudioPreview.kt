package org.pstpn.corona

import java.util.Base64
import kotlin.math.roundToInt

private const val waveformSize = 64
private const val waveformLength = 88

// Preview values describe an idle row only. The player supplies its own
// duration, seek range and high-resolution envelope once it opens the file.
internal class AudioPreview private constructor(
    val durationMs: Int,
    val waveform: String?,
    val peaks: FloatArray?,
) {
    companion object {
        fun read(file: Obj): AudioPreview? {
            val ms = file.integer("durationMs")?.takeIf { it in 1..Int.MAX_VALUE.toLong() }
                ?.toInt() ?: return null
            val encoded = file.opt("waveform") as? String
            val bytes = encoded?.takeIf { it.length == waveformLength }?.let { value ->
                try {
                    Base64.getDecoder().decode(value).takeIf { data ->
                        data.size == waveformSize && Base64.getEncoder().encodeToString(data) == value
                    }
                } catch (_: IllegalArgumentException) {
                    null
                }
            }
            return AudioPreview(ms, encoded.takeIf { bytes != null }, bytes?.levels())
        }

        fun measured(durationMs: Int, peaks: FloatArray? = null): AudioPreview? {
            if (durationMs <= 0) return null
            val bytes = peaks?.let(::envelope)
            return AudioPreview(durationMs, bytes?.let { Base64.getEncoder().encodeToString(it) }, bytes?.levels())
        }

        private fun ByteArray.levels() = FloatArray(size) { (this[it].toInt() and 255) / 255f }

        // Keep short attacks, including the first and last sample. For a very
        // short take each measured interval can span more than one output bin.
        private fun envelope(peaks: FloatArray): ByteArray? {
            if (peaks.isEmpty() || peaks.size > 8192) return null
            val bytes = ByteArray(waveformSize)
            for (index in bytes.indices) {
                val first = index * peaks.size / waveformSize
                val end = maxOf(first + 1, (index + 1) * peaks.size / waveformSize)
                var peak = 0f
                for (i in first until end) {
                    val amplitude = peaks[i]
                    if (amplitude !in 0f..1f) return null
                    peak = maxOf(peak, amplitude)
                }
                bytes[index] = (peak * 255f).roundToInt().toByte()
            }
            return bytes
        }
    }
}
