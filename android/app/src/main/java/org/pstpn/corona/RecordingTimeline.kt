package org.pstpn.corona

import android.os.SystemClock
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.pow
import kotlinx.coroutines.flow.collectLatest

internal class RecordingScrub(
    private val down: Offset,
    private val width: Float,
    private val slop: Float,
    private val fineDistance: Float,
) {
    private var lastX = down.x
    var fine = false
        private set
    private var fraction: Float? = null
    var ended = width <= 0f
        private set

    fun move(point: Offset): Float? {
        if (ended) return null
        val dy = abs(point.y - down.y)
        val precise = dy > fineDistance
        val current = fraction
        if (current == null) {
            val dx = abs(point.x - down.x)
            if (maxOf(dx, dy) < slop) return null
            if (dy >= dx) {
                cancel()
                return null
            }
            fraction = (point.x / width).coerceIn(0f, 1f)
        } else if (fine == precise) {
            val delta = (point.x - lastX) / width * if (fine) .2f else 1f
            fraction = (current + delta).coerceIn(0f, 1f)
        }
        // Rebase at every visible position, including mode changes and the
        // two ends. Reversing never has to undo travel beyond the track.
        lastX = point.x
        fine = precise
        return fraction
    }

    fun release(point: Offset): Float? {
        val result = move(point)
        if (ended) return null
        ended = true
        return result ?: (point.x / width).coerceIn(0f, 1f)
    }

    fun cancel() {
        ended = true
    }
}

// RecordingPlayer samples at 80 ms. Only smooth consecutive, advancing
// samples of short recordings and never run ahead by more than one sample.
internal fun recordingLookahead(previous: Int?, current: Int?, total: Int, moving: Boolean): Int {
    if (!moving || previous == null || current == null || total !in 1..30_000) return 0
    if (current - previous !in 1..160 || current !in 0 until total) return 0
    return minOf(80, total - current)
}

@Composable
internal fun RecordingPosition(
    track: RecordingTrack,
    slider: SliderState,
    audio: RecordingPlayer,
    peaks: FloatArray?,
    style: RecordingStyle,
    enabled: Boolean,
    motion: Boolean,
    modifier: Modifier,
    onScrub: (Boolean?) -> Unit,
) {
    val total = track.duration
    var seeking by remember(track) { mutableStateOf(false) }
    var seekVersion by remember(track) { mutableIntStateOf(0) }
    val moving = enabled && motion && track.ready && track.playing
    var advance by remember(track) { mutableFloatStateOf(0f) }
    LaunchedEffect(track, slider, moving, seekVersion) {
        var previous: Int? = null
        snapshotFlow { if (seeking) null else track.position }.collectLatest { position ->
            val window = recordingLookahead(previous, position, total, moving)
            previous = position
            advance = 0f
            if (position == null || seeking) return@collectLatest
            slider.value = position.toFloat()
            if (window == 0) return@collectLatest
            val start = SystemClock.uptimeMillis()
            do {
                val elapsed = withFrameNanos { SystemClock.uptimeMillis() - start }
                if (seeking || track.position != position) return@collectLatest
                advance = minOf(window.toLong(), elapsed).toFloat()
            } while (elapsed < window)
        }
    }
    fun preview(value: Float) {
        seeking = true
        slider.value = value
    }
    fun commit() {
        audio.seek(track, slider.value.toInt())
        advance = 0f
        seekVersion++
        seeking = false
    }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Box(modifier.recordingTrack(style)) {
            Slider(
                state = slider,
                enabled = enabled,
                onValueChange = ::preview,
                onValueChangeFinished = ::commit,
                modifier = Modifier.fillMaxSize().semantics {
                    contentDescription = localCopy("Recording position")
                    stateDescription = recordingPositionLabel(slider.value.toInt(), total) + " / " + recordingDurationLabel(total)
                },
                thumb = { Spacer(Modifier.size(1.dp)) },
                track = {
                    RecordingWaveform(peaks, style) {
                        val offset = if (moving && !seeking) advance else 0f
                        (slider.value + offset) / total
                    }
                },
            )
            if (enabled) MediaScrubLayer(
                owner = slider,
                preview = { preview(it * total) },
                commit = ::commit,
                cancel = {
                    if (seeking) {
                        slider.value = track.position.toFloat()
                        seeking = false
                    }
                },
                onScrub = onScrub,
            )
        }
    }
}

// This sibling takes pointer hits only. The native slider keeps keyboard
// focus and range semantics. A drag previews locally until its original
// pointer is released. Vertical intent stays with the list.
@Composable
internal fun BoxScope.MediaScrubLayer(
    owner: Any,
    preview: (Float) -> Unit,
    commit: () -> Unit,
    cancel: () -> Unit,
    onScrub: (Boolean?) -> Unit = {},
) {
    val update by rememberUpdatedState(preview)
    val finish by rememberUpdatedState(commit)
    val abort by rememberUpdatedState(cancel)
    val precision by rememberUpdatedState(onScrub)
    Spacer(
        Modifier.matchParentSize().pointerInput(owner) {
            awaitEachGesture {
                val down = awaitFirstDown()
                down.consume()
                val scrub = RecordingScrub(down.position, size.width.toFloat(), viewConfiguration.touchSlop, 24.dp.toPx())
                var committed = false
                try {
                    while (!scrub.ended) {
                        val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                        if (change.isConsumed) break
                        if (change.changedToUp()) {
                            val fraction = scrub.release(change.position) ?: break
                            change.consume()
                            update(fraction)
                            finish()
                            committed = true
                            break
                        }
                        val fraction = scrub.move(change.position) ?: continue
                        change.consume()
                        precision(scrub.fine)
                        update(fraction)
                    }
                } finally {
                    scrub.cancel()
                    precision(null)
                    if (!committed) abort()
                }
            }
        },
    )
}

// The decoder normalizes the envelope once. Average quiet stretches while
// retaining the attack of a syllable, even over long recordings.
internal fun syllableHeights(peaks: FloatArray?, width: Float, height: Float): FloatArray? {
    if (peaks == null || peaks.isEmpty() || width <= 0f || height <= 0f) return null
    val count = maxOf(1, (width / 6.4f).toInt())
    return FloatArray(count) { i ->
        val first = i * peaks.size / count
        val end = ((i + 1) * peaks.size + count - 1) / count
        var sum = 0f
        var peak = 0f
        for (index in first until end) {
            sum += peaks[index]
            peak = maxOf(peak, peaks[index])
        }
        val value = (sum / (end - first) * .42f + peak * .58f).coerceIn(0f, 1f)
        maxOf(4f, value.pow(1.17f) * height * .86f).coerceAtMost(height)
    }
}

private fun Modifier.recordingTrack(style: RecordingStyle) =
    if (style == RecordingStyle.File) height(53.dp).padding(horizontal = 1.dp)
    else height(48.dp).padding(horizontal = 6.dp)

@Composable
internal fun RecordingPlaceholder(peaks: FloatArray?, style: RecordingStyle, modifier: Modifier) {
    Box(modifier.recordingTrack(style), contentAlignment = Alignment.Center) {
        RecordingWaveform(peaks, style)
    }
}

@Composable
private fun RecordingWaveform(peaks: FloatArray?, style: RecordingStyle, progress: (() -> Float)? = null) {
    Spacer(
        Modifier.fillMaxWidth().height(if (style == RecordingStyle.File) 45.dp else 38.dp).drawWithCache {
            val heights = syllableHeights(peaks, size.width / density, size.height / density)
            val signal = Path()
            if (heights == null) {
                // Uniform points mark an unmeasured track. Never invent
                // syllables or open a remote recording just to draw it.
                val count = (size.width / 6.4.dp.toPx()).toInt().coerceAtLeast(1)
                val step = size.width / count
                val r = minOf(1.4.dp.toPx(), step / 2f)
                val y = size.height / 2f
                repeat(count) { i ->
                    val x = (i + .5f) * step
                    signal.addRoundRect(RoundRect(x - r, y - r, x + r, y + r, CornerRadius(r)))
                }
            } else {
                val step = size.width / heights.size
                val width = maxOf(3.dp.toPx(), step - 2.1.dp.toPx()).coerceAtMost(step)
                for (i in heights.indices) {
                    val left = (i + .5f) * step - width / 2f
                    val height = heights[i] * density
                    val top = (size.height - height) / 2f
                    val radius = CornerRadius(minOf(width, height) / 2f)
                    signal.addRoundRect(RoundRect(left, top, left + width, top + height, radius))
                }
            }
            val marker = minOf(2.dp.toPx(), size.width)
            onDrawBehind {
                drawPath(signal, style.waveform, alpha = if (heights == null) .62f else 1f)
                if (progress != null && marker > 0f) {
                    val x = progress().coerceIn(0f, 1f) * size.width
                    clipRect(right = x) { drawPath(signal, style.played) }
                    val at = x.coerceIn(marker / 2f, size.width - marker / 2f)
                    drawLine(style.played, Offset(at, marker / 2f), Offset(at, size.height - marker / 2f),
                        marker, StrokeCap.Round)
                }
            }
        },
    )
}
