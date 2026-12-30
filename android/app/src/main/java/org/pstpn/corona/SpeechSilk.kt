package org.pstpn.corona

import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.core.graphics.withTranslation
import kotlin.math.*
import kotlin.random.Random

internal fun Modifier.speechSunrise() = drawWithCache {
    val direction = Offset(.485f, .875f)
    val span = size.width * direction.x + size.height * direction.y
    val center = Offset(size.width * .5f, size.height * .5f)
    val gradient = Brush.linearGradient(
        0f to Color(0xFFFFC068), .3214f to Color(0xFFFF892F),
        .625f to Color(0xFFFD5B14), 1f to Color(0xFFFF9647),
        start = center - direction * (.56f * span),
        end = center + direction * (.56f * span),
    )
    val random = Random(217)
    val noise = IntArray(128 * 128) { (0xFF000000.toInt() or (random.nextInt(256) * 0x010101)) }
    val tile = Bitmap.createBitmap(noise, 128, 128, Bitmap.Config.ARGB_8888)
    val grain = ShaderBrush(BitmapShader(tile, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT))
    onDrawBehind {
        drawRect(gradient)
        drawRect(grain, alpha = .048f, blendMode = BlendMode.Overlay)
    }
}

@Composable
internal fun SpeechSilk(
    modifier: Modifier,
    horizontal: Boolean,
    animate: Boolean,
    reduced: Boolean,
    level: () -> Float,
) {
    var time by remember { mutableDoubleStateOf(0.0) }
    val latestLevel by rememberUpdatedState(level)
    var energy by remember { mutableFloatStateOf(0f) }
    if (animate && !reduced) {
        LaunchedEffect(Unit) {
            var last = withFrameNanos { it }
            while (true) {
                val now = withFrameNanos { it }
                if (now - last < 15_000_000L) continue
                val elapsed = min(.067, (now - last) * 1e-9)
                last = now
                time += elapsed
                energy += (latestLevel() - energy) * (1f - exp(-10f * elapsed.toFloat()))
            }
        }
    }
    val reverse = horizontal && LocalLayoutDirection.current == LayoutDirection.Rtl
    Spacer(
        modifier.graphicsLayer {
            clip = true
            scaleX = if (reverse) -1f else 1f
        }.drawWithCache {
            val silk = SunSculpture(size.width, size.height, density, horizontal)
            onDrawBehind {
                if (size.width > 0 && size.height > 0) {
                    silk.draw(
                        drawContext.canvas.nativeCanvas,
                        if (reduced) 1.8 else time,
                        if (reduced) 0f else energy,
                    )
                }
            }
        }
    )
}

// A strip's height is the canvas scale. Cache both gradients at each
// aspect ratio so drawing the 82 translucent sections allocates no shaders.
private class SilkLight(width: Float) {
    val face = LinearGradient(
        -width, -1f, width * .95f, 1f,
        intArrayOf(
            0xFFFFF2C4.toInt(), 0xFFFFBF65.toInt(), 0xFFFF7B13.toInt(),
            0xFFF14900.toInt(), 0xFFB82B00.toInt(), 0xFFFC5A06.toInt(), 0xFFFFB34E.toInt(),
        ),
        floatArrayOf(0f, .07f, .34f, .58f, .83f, .96f, 1f), Shader.TileMode.CLAMP,
    )
    val rim = LinearGradient(
        -width * .6f, -1f, width, 1f,
        intArrayOf(
            0xFFFFFFDF.toInt(), 0xFFFFDE87.toInt(), 0xFFFF9B46.toInt(),
            0xFFFFC079.toInt(), 0xFFFFB54F.toInt(),
        ),
        floatArrayOf(0f, .15f, .46f, .76f, 1f), Shader.TileMode.CLAMP,
    )
}

private class SunSculpture(
    private val w: Float,
    private val h: Float,
    private val pixelRatio: Float,
    private val horizontal: Boolean,
) {
    private val radius = min(w * .335, h * .355)
    private val center = w * if (horizontal) .419 else .51
    private val span = w * if (horizontal) 1.035 else 1.19
    private val light = Array(29) { SilkLight(.13f + it * .01f) }
    private val shape = DoubleArray(82) { sin(PI * it / 81).coerceAtLeast(0.0) }
    private val envelope = DoubleArray(shape.size) { .33 + .71 * shape[it].pow(.84) }
    private val face = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val glint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = 0xFFFFF9D1.toInt()
    }
    private val crease = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = 0x4A872300
    }
    private val shade = Paint().apply {
        shader = RadialGradient(
            w * .54f, 0f, max(1f, w * .43f), 0x707C1D09, 0x00932E03, Shader.TileMode.CLAMP,
        )
    }

    fun draw(canvas: Canvas, time: Double, energy: Float) {
        val remaining = (1 - time / .74).coerceAtLeast(0.0)
        val intro = 1 - remaining * remaining * remaining
        val sway = .13 * sin(time * .8)
        val variation = .6 * cos(time * .55)
        canvas.withTranslation(0f, h * .832f) {
            scale(1f, .17f)
            shade.alpha = (133 * intro).toInt()
            drawRect(0f, -w, w, w, shade)
        }

        for (i in shape.indices) {
            val u = i.toDouble() / shape.lastIndex
            val t = u * PI * 2
            val tilt = -.42 + .69 * cos(1.47 * t + time * .48) + sway
            val taper = if (horizontal) ((u - .71) / .29).coerceIn(0.0, 1.0) else 0.0
            val wave = (envelope[i] + .13 * sin(t * 2.7 + time * 1.14)) * (1 - .97 * taper * taper)
            val length = radius * wave * (.8 + .21 * intro) * (1 + energy * .11 * cos(2 * t + time * 6.8))
            if (length < .5) continue
            val bend = radius * (.27 * sin(1.25 * t + variation) + .045 * cos(2 * t - time * .3) - .65 * (u - .5))
            val width = (.27 + .14 * sin(t * 1.5 + time * .47 + 1.6)).toFloat()
            val room = max(2.0, h * .468 - length * hypot(cos(tilt), width * sin(tilt)))
            val x = center + (u - .5) * span
            val y = h * .5 + room * tanh(bend / room)
            canvas.withTranslation(x.toFloat(), y.toFloat()) {
                rotate(Math.toDegrees(tilt + .55 * (1 - intro)).toFloat())
                scale(length.toFloat(), length.toFloat())

                val glow = light[((width - .13f) * 100).roundToInt().coerceIn(light.indices)]
                val stroke = pixelRatio / length.toFloat()
                face.shader = glow.face
                face.alpha = (255 * (.38 + .21 * shape[i])).roundToInt()
                drawOval(-width, -1f, width, 1f, face)
                rim.shader = glow.rim
                val shine = sin(t + time * .68)
                rim.alpha = (255 * (.65 + .35 * shine * shine)).roundToInt()
                rim.strokeWidth = stroke * (1.34 + .69 * cos(t * 1.9 + time * .79)).toFloat()
                drawOval(-width, -1f, width, 1f, rim)
                crease.strokeWidth = stroke * .62f
                drawArc(-width * .96f, -.982f, width * .96f, .982f, 21.6f, 145.8f, false, crease)
                val highlight = sin(t * 1.27 - time)
                val squared = highlight * highlight
                glint.strokeWidth = stroke * 1.32f
                glint.alpha = (255 * (.4 + .53 * squared * squared * squared)).roundToInt()
                drawArc(-width * .98f, -.994f, width * .98f, .994f, 230.4f, 79.2f, false, glint)
            }
        }
    }
}
