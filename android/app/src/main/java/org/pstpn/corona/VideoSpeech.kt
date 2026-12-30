package org.pstpn.corona

import android.media.AudioFormat
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt
import kotlinx.coroutines.*

internal fun videoSpeechIssue(audio: Int?, duration: Int): String? = when {
    audio == null -> "no-audio"
    duration > 600_000 -> "long"
    else -> null
}

// Web Audio accepts PCM even when its container decoder does not support a
// movie. Decode only the selected sound track and never pass video frames on.
internal suspend fun videoSpeech(file: File): ByteArray = withContext(Dispatchers.Default) {
    val reader = MediaExtractor()
    try {
        ensureActive()
        val metadata = inspectVideo(file)
        videoSpeechIssue(metadata.audio, metadata.duration)?.let { throw SpeechInputFailure(it) }
        val audio = requireNotNull(metadata.audio)
        file.inputStream().use { reader.setDataSource(it.fd) }
        val track = reader.getTrackFormat(audio)
        require(track.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true)
        if (track.containsKey(MediaFormat.KEY_DURATION) && track.getLong(MediaFormat.KEY_DURATION) > 600_000_000L)
            throw SpeechInputFailure("long")
        val wav = SpeechWave()
        decodeAudioTrack(reader, audio) { data, offset, size, _, format ->
            val encoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING))
                format.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
            val bytes = when (encoding) {
                AudioFormat.ENCODING_PCM_16BIT -> 2
                AudioFormat.ENCODING_PCM_FLOAT -> 4
                AudioFormat.ENCODING_PCM_8BIT -> 1
                else -> throw SpeechInputFailure("format")
            }
            wav.append(data, offset, size, format.getInteger(MediaFormat.KEY_SAMPLE_RATE),
                format.getInteger(MediaFormat.KEY_CHANNEL_COUNT), bytes)
        }
        ensureActive()
        wav.finish()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: SpeechInputFailure) {
        throw failure
    } catch (_: Exception) {
        throw SpeechInputFailure("format")
    } finally {
        reader.release()
    }
}

// Average over each output interval, carrying the fractional sample clock
// across codec buffers. Bound both the decoded duration and the byte count.
internal class SpeechWave {
    private val rate = 16_000
    private val limit = 44 + rate * 2 * 600
    private var bytes = ByteArray(64 * 1024)
    private var end = 44
    private var inputRate = 0
    private var frames = 0L
    private var phase = 0
    private var sum = 0.0
    private var count = 0
    private var audible = false

    fun append(data: ByteBuffer, offset: Int, size: Int, hz: Int, channels: Int, depth: Int) {
        require(hz in 1..384_000 && channels in 1..32 && (depth == 1 || depth == 2 || depth == 4))
        require(offset >= 0 && size >= 0 && offset <= data.limit() - size)
        require(inputRate == 0 || inputRate == hz)
        inputRate = hz
        val samples = data.duplicate().order(ByteOrder.nativeOrder())
        samples.position(offset)
        val block = size / (channels * depth)
        frames += block
        if (frames > hz * 600L) throw SpeechInputFailure("long")
        repeat(block) {
            var value = 0.0
            repeat(channels) {
                value += when (depth) {
                    1 -> ((samples.get().toInt() and 255) - 128) * 256.0
                    2 -> samples.short.toDouble()
                    else -> samples.float.let { if (it.isFinite()) it.coerceIn(-1f, 1f) * 32767.0 else 0.0 }
                }
            }
            sum += value / channels
            count++
            phase += rate
            if (phase >= hz) {
                val mono = (sum / count).roundToInt().coerceIn(-32768, 32767)
                while (phase >= hz) {
                    if (end + 2 > limit) throw SpeechInputFailure("long")
                    if (end + 2 > bytes.size) bytes = bytes.copyOf(minOf(limit, bytes.size * 2))
                    bytes[end++] = mono.toByte()
                    bytes[end++] = (mono shr 8).toByte()
                    phase -= hz
                }
                audible = audible || mono != 0
                sum = 0.0
                count = 0
            }
        }
    }

    fun finish(): ByteArray {
        if (end == 44) throw SpeechInputFailure("format")
        if (!audible) throw SpeechInputFailure("silent")
        ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray())
            putInt(end - 8)
            put("WAVEfmt ".toByteArray())
            putInt(16)
            putShort(1)
            putShort(1)
            putInt(rate)
            putInt(rate * 2)
            putShort(2)
            putShort(16)
            put("data".toByteArray())
            putInt(end - 44)
        }
        return bytes.copyOf(end)
    }
}
