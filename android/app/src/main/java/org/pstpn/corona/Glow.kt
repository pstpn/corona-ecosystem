package org.pstpn.corona

import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.provider.Settings
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlin.math.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// Precompute the angular terms once per frame. The inner loop does no
// trigonometry and reuses the same paths while switching tabs.
private class Filament {
    var x = 0.0
    var y = 0.0
    var radius = 0.0
    var depth = 0.0
    val radial = DoubleArray(10)
    val height = DoubleArray(4)

    fun set(a: Double, t: Double, force: Double) {
        x = cos(a)
        y = sin(a)
        val b = a - .24 * t
        val twist = 2 * a + .65 * sin(3 * b) + .7 * cos(b + .9 * t)
        val swell =
            .77 + .28 * sin(3 * a - .61 * t + 1) + .19 * sin(5 * a + .45 * t) + .06 * sin(9 * a - t)
        val w = (.28 - .13 * force) * swell
        radius =
            .81 + .055 * sin(3 * b + .5) + .047 * cos(2 * a + t * .4) + .036 * sin(5 * a + t * .5)
        depth = .18 * cos(2 * a - .5 * t)
        val third = 3 * twist + 4 * a + t
        val fifth = 5 * twist - 3 * a - t
        radial[0] = .8 * w * cos(twist)
        radial[1] = -.8 * w * sin(twist)
        radial[2] = .23 * w * sin(third)
        radial[3] = .23 * w * cos(third)
        radial[4] = .17 * w * sin(fifth)
        radial[5] = .17 * w * cos(fifth)
        radial[6] = .025 * sin(9 * a + t)
        radial[7] = .025 * cos(9 * a + t)
        radial[8] = .018 * cos(13 * a - t)
        radial[9] = -.018 * sin(13 * a - t)
        height[0] = w * sin(twist)
        height[1] = w * cos(twist)
        height[2] = .06 * sin(5 * a + t)
        height[3] = .06 * cos(5 * a + t)
    }
}

private class RingFrame {
    private val columns = Array(157) { Filament() }
    private val radial = DoubleArray(10)
    private val depth = DoubleArray(4)
    private val path = Path()
    private val paint =
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            xfermode = PorterDuffXfermode(PorterDuff.Mode.ADD)
        }
    private val mask =
        arrayOf(
            0f to Color.Transparent,
            .11f to Color.White,
            .89f to Color.White,
            1f to Color.Transparent,
        )
    private val horizontal = Brush.horizontalGradient(*mask)
    private val vertical = Brush.verticalGradient(*mask)
    private var t = .48
    private var power = 0.0
    private var echo = 0.0
    private var heldTime = 0.0
    private var held = false
    private val colors = doubleArrayOf(.575, .45, .726, .932, .575)

    fun step(seconds: Double, down: Boolean) {
        if (held != down) {
            if (down) heldTime = 0.0 else echo = power
            held = down
        }
        if (down) heldTime += seconds
        t += seconds * (.27 + power * .46)
        power += ((if (down) 1.0 else 0.0) - power) * (1 - exp(-seconds * 3.2))
        echo *= exp(-seconds * 3.05)
    }

    fun render(scope: DrawScope, stillHeld: Boolean) =
        with(scope) {
            val scale = min(size.width * .36, size.height * .423) * (1 - .17 * power + .17 * echo)
            if (scale <= 0.0) return@with
            val angle = .70 + .085 * sin(t * .4)
            val tiltC = cos(angle)
            val tiltS = sin(angle)
            val spin = .165 + .075 * cos(.23 * t)
            val spinC = cos(spin)
            val spinS = sin(spin)
            val tint =
                when {
                    stillHeld -> 1.0
                    held -> 1 - .54 * exp(-12 * heldTime)
                    else -> power
                }
            val cycle = heldTime / 2.35
            val n = cycle.toInt() % 4
            val f = cycle - floor(cycle)
            val hue = colors[n] + (colors[n + 1] - colors[n]) * f * f * (3 - 2 * f)
            val ink =
                Color.hsv(
                    ((.61 + (hue - .61) * tint) * 360).toFloat(),
                    (.25 + .56 * tint).toFloat(),
                    1f,
                )
            val canvas = drawContext.canvas.nativeCanvas
            val strands = (size.height / density * 1.15).toInt().coerceIn(168, 264)
            val width = .41.dp.toPx()
            val glow = 3.8.dp.toPx()
            for (j in columns.indices) columns[j].set(j * 2 * PI / columns.lastIndex, t, power)
            drawCircle(
                Brush.radialGradient(
                    listOf(Color.Transparent, ink.copy(alpha = .14f), Color.Transparent),
                    center,
                    scale.toFloat() * 1.16f,
                ),
                radius = scale.toFloat() * 1.16f,
            )
            for (i in 0 until strands) {
                val v = i * 2 * PI / strands + t * .42
                val fuzz = sin(i * 239.03)
                radial[0] = cos(v)
                radial[1] = sin(v)
                radial[2] = cos(3 * v)
                radial[3] = sin(3 * v)
                radial[4] = cos(5 * v)
                radial[5] = sin(5 * v)
                radial[6] = cos(6 * v)
                radial[7] = sin(6 * v)
                radial[8] = cos(9 * v)
                radial[9] = sin(9 * v)
                depth[0] = radial[0]
                depth[1] = radial[1]
                depth[2] = cos(4 * v)
                depth[3] = sin(4 * v)
                path.rewind()
                val offset = (.013 + .035 * fuzz.pow(8)) * fuzz
                for (j in columns.indices) {
                    val c = columns[j]
                    var r = c.radius + offset
                    for (n in radial.indices) r += c.radial[n] * radial[n]
                    var z = c.depth
                    for (n in depth.indices) z += c.height[n] * depth[n]
                    val xx = r * c.x
                    val yy = r * c.y * tiltC - z * tiltS
                    val k = scale / (1 - .21 * (r * c.y * tiltS + z * tiltC))
                    val x = (center.x + (spinC * xx - spinS * yy) * k).toFloat()
                    val y = (center.y - (spinS * xx + spinC * yy) * k).toFloat()
                    if (j == 0) path.moveTo(x, y) else path.lineTo(x, y)
                    if (i % 3 == 0 && j % 13 == 0) {
                        val phase = ((i * 101 + j * 67) * .0093 + t * .078) % 1
                        val d = scale * (.085 + phase * phase * .44)
                        drawCircle(
                            ink.copy(alpha = .53f),
                            ((.22 + phase * phase * .42) * density).toFloat(),
                            Offset(
                                (x + fuzz * d).toFloat(),
                                (y + sin(v + j * 7 + t) * d).toFloat(),
                            ),
                        )
                    }
                }
                paint.strokeWidth = width
                paint.color =
                    ink.copy(
                            alpha =
                                ((.105 + .045 * fuzz) * (1 + .65 * power + .42 * echo)).toFloat()
                        )
                        .toArgb()
                canvas.drawPath(path, paint)
                if (i % 3 == 0) {
                    paint.strokeWidth = glow
                    paint.alpha = 6
                    canvas.drawPath(path, paint)
                }
            }
            drawRect(horizontal, blendMode = BlendMode.DstIn)
            drawRect(vertical, blendMode = BlendMode.DstIn)
        }
}

@Composable
fun Glow(height: Int = 218, active: Boolean = true) {
    val context = LocalContext.current
    var foreground by remember { mutableStateOf(false) }
    var down by remember { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        foreground = true
        onPauseOrDispose {
            foreground = false
            down = false
        }
    }
    val reduced =
        remember(foreground) {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f,
            ) == 0f
        }
    var bounds by remember { mutableStateOf(IntSize.Zero) }
    val displayed = remember { mutableStateOf<ImageBitmap?>(null) }
    // Trace into bounded, rotating buffers off the UI thread. The UI only
    // composites the last finished frame, even on a software renderer.
    LaunchedEffect(active, foreground, reduced, bounds, reduced && down) {
        if (!active || !foreground || bounds == IntSize.Zero) return@LaunchedEffect
        val ratio = minOf(1f, 690f / bounds.width, 360f / bounds.height)
        val w = max(1, (bounds.width * ratio).roundToInt())
        val h = max(1, (bounds.height * ratio).roundToInt())
        val buffers = Array(if (reduced) 1 else 3) { ImageBitmap(w, h) }
        val renderer = CanvasDrawScope()
        val frame = RingFrame()
        val density = Density(h.toFloat() / height)
        val extent = Size(w.toFloat(), h.toFloat())
        var cursor = 0
        var last = 0L
        while (true) {
            val now = withFrameNanos { it }
            if (now - last < 37_000_000L) continue
            val bitmap = buffers[cursor]
            val pressed = down
            withContext(Dispatchers.Default) {
                if (!reduced) frame.step(min(.067, (now - last) * 1e-9), pressed)
                renderer.draw(density, LayoutDirection.Ltr, Canvas(bitmap), extent) {
                    drawRect(Color.Transparent, blendMode = BlendMode.Clear)
                    frame.render(this, reduced && pressed)
                }
                bitmap.prepareToDraw()
            }
            displayed.value = bitmap
            if (reduced) break
            cursor = (cursor + 1) % buffers.size
            last = now
        }
    }
    Canvas(
        Modifier.fillMaxWidth()
            .height(height.dp)
            .onSizeChanged { bounds = it }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    down = true
                    try {
                        waitForUpOrCancellation()
                    } finally {
                        down = false
                    }
                }
            }
    ) {
        displayed.value?.let { image ->
            drawImage(image, dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()))
        }
    }
}
