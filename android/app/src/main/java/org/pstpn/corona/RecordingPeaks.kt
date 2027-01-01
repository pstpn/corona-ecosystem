package org.pstpn.corona

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlinx.coroutines.*

// The timeline works independently of analysis. Keep only the peaks,
// and use a plain seek track for long or unsupported recordings.
internal suspend fun recordingPeaks(
    data: RecordingSource?,
    file: File?,
    durationMs: Int,
): FloatArray? {
    if (durationMs !in 1..voiceLimitMillis) return null
    return withTimeoutOrNull(5_000) {
        withContext(Dispatchers.Default) {
            val reader = MediaExtractor()
            try {
                if (data != null) reader.setDataSource(data)
                else reader.setDataSource(requireNotNull(file).path)
                val audio = (0 until reader.trackCount).firstOrNull {
                    reader.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
                } ?: return@withContext null
                val peaks = PeakEnvelope(durationMs)
                decodeAudioTrack(reader, audio, peaks::append)
                peaks.normalized()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            } finally {
                reader.release()
            }
        }
    }
}

internal suspend fun decodeAudioTrack(
    reader: MediaExtractor,
    track: Int,
    append: (ByteBuffer, Int, Int, Long, MediaFormat) -> Unit,
) {
    reader.selectTrack(track)
    val format = reader.getTrackFormat(track)
    val mime = requireNotNull(format.getString(MediaFormat.KEY_MIME))
    if (mime == MediaFormat.MIMETYPE_AUDIO_RAW) {
        val block = ByteBuffer.allocateDirect(256 * 1024)
        while (true) {
            currentCoroutineContext().ensureActive()
            block.clear()
            val size = reader.readSampleData(block, 0)
            if (size < 0) return
            append(block, 0, size, reader.sampleTime, format)
            if (!reader.advance()) return
        }
    }
    val codec = MediaCodec.createDecoderByType(mime)
    try {
        codec.configure(format, null, null, 0)
        codec.start()
        val info = MediaCodec.BufferInfo()
        var output = format
        var drained = false
        while (true) {
            currentCoroutineContext().ensureActive()
            if (!drained) {
                val index = codec.dequeueInputBuffer(2_000)
                if (index >= 0) {
                    val buffer = requireNotNull(codec.getInputBuffer(index))
                    val count = reader.readSampleData(buffer, 0)
                    if (count < 0) {
                        codec.queueInputBuffer(index, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        drained = true
                    } else {
                        codec.queueInputBuffer(index, 0, count, reader.sampleTime, 0)
                        reader.advance()
                    }
                }
            }
            val index = codec.dequeueOutputBuffer(info, 2_000)
            if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) output = codec.outputFormat
            if (index < 0) continue
            if (info.size > 0) {
                val pcm = requireNotNull(codec.getOutputBuffer(index))
                append(pcm, info.offset, info.size, info.presentationTimeUs, output)
            }
            codec.releaseOutputBuffer(index, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
        }
    } finally {
        codec.release()
    }
}

internal class PeakEnvelope(durationMs: Int) {
    // Keep word boundaries on longer clips instead of reducing a whole
    // phrase to one peak. The longest supported recording uses at most 16 KiB.
    private val bins = FloatArray((durationMs / 20).coerceIn(144, 4096))
    private val perMicrosecond = bins.size / (durationMs * 1000.0)

    fun append(pcm: ByteBuffer, offset: Int, size: Int, start: Long, format: MediaFormat) {
        val rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        val encoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING))
            format.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
        val bytes = when (encoding) {
            AudioFormat.ENCODING_PCM_16BIT -> 2
            AudioFormat.ENCODING_PCM_FLOAT -> 4
            AudioFormat.ENCODING_PCM_8BIT -> 1
            else -> return
        }
        append(pcm, offset, size, start, rate, channels, bytes)
    }

    fun append(pcm: ByteBuffer, offset: Int, size: Int, start: Long, rate: Int, channels: Int, bytes: Int) {
        require(rate in 1..384_000 && channels in 1..32 && (bytes == 1 || bytes == 2 || bytes == 4))
        pcm.order(ByteOrder.nativeOrder())
        val frameSize = bytes * channels
        val origin = start * perMicrosecond
        val stride = perMicrosecond * 1_000_000.0 / rate
        for (frame in 0 until size / frameSize step maxOf(1, rate / 8_000)) {
            val bin = (origin + stride * frame).toInt().coerceIn(bins.indices)
            val index = offset + frame * frameSize
            var peak = bins[bin]
            for (channel in 0 until channels) {
                val p = index + channel * bytes
                val sample = when (bytes) {
                    1 -> ((pcm.get(p).toInt() and 255) - 128).toFloat()
                    2 -> pcm.getShort(p).toFloat()
                    else -> pcm.getFloat(p)
                }
                if (sample.isFinite()) peak = maxOf(peak, abs(sample))
            }
            bins[bin] = peak
        }
    }

    fun normalized(): FloatArray? {
        val max = bins.maxOrNull() ?: return null
        if (max == 0f) return null
        for (i in bins.indices) bins[i] /= max
        return bins
    }
}
