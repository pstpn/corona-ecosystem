package org.pstpn.corona

import android.animation.ValueAnimator
import androidx.compose.animation.core.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

internal val entryEase = CubicBezierEasing(.19f, .85f, .25f, 1f)
internal val easeOut = CubicBezierEasing(0f, 0f, .58f, 1f)
internal const val RaysMillis = 286
internal const val SendMillis = 232
internal const val EditMillis = 303
internal const val AttachmentMillis = 238
internal const val SpaceMillis = 174
internal const val PhotoMillis = 248
internal const val CallFoldMillis = 225

internal fun foldScale(length: Float, target: Float, progress: Float) =
    if (length <= 0f || target <= 0f) 1f else 1f + (target / length - 1f) * progress

// Keep the camera's aspect ratio all the way to the measured return strip.
internal fun callFoldLimit(width: Float, height: Float, target: androidx.compose.ui.geometry.Rect): Float {
    if (width <= 0 || height <= 0 || target.isEmpty) return 1f
    return maxOf(target.width / width, target.height / height).coerceAtMost(1f)
}

@Composable
internal fun interactionMotion() =
    ValueAnimator.areAnimatorsEnabled() && LocalInputModeManager.current.inputMode != InputMode.Keyboard

internal fun rayStrength(progress: Float): Float {
    val t = progress.coerceIn(0f, 1f)
    return if (t <= .38f) t / .38f else (1f - t) / .62f
}

internal fun DrawScope.drawRays(origin: Offset, color: Color, progress: Float, small: Boolean = false) {
    val alpha = rayStrength(progress)
    if (alpha <= 0f) return
    val growing = progress < .38f
    val radius = if (growing) 9f + 7f * alpha else 16f + (if (small) 3f else 9f) * (1f - alpha)
    val length = 6.dp.toPx() * if (growing) .1f + .9f * alpha else .22f + .78f * alpha
    val width = 2.5.dp.toPx()
    val start = Offset(origin.x - width / 2f, origin.y - radius.dp.toPx() - length / 2f)
    repeat(6) { index ->
        rotate(10f + index * 60f, origin) {
            drawRoundRect(color, start, Size(width, length), CornerRadius(width / 2f), alpha = alpha)
        }
    }
}

// Observe the existing gesture. Click handling, scrolling and cancellation
// stay with the native control, and no part of its hit area moves.
@Composable
internal fun Modifier.pressRays(color: Color = Pearl, enabled: Boolean = true): Modifier {
    if (!enabled || !interactionMotion()) return this
    var progress by remember { mutableFloatStateOf(1f) }
    var origin by remember { mutableStateOf(Offset.Unspecified) }
    return drawWithContent {
        drawContent()
        if (progress < 1f) drawRays(if (origin.isSpecified) origin else center, color, progress)
    }.pointerInput(Unit) {
        coroutineScope {
            var burst: Job? = null
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                burst?.cancel()
                progress = 1f
                // Native pressed feedback starts on contact. Emit rays only
                // for a completed tap, never for a scroll or long press.
                val up = waitForUpOrCancellation(PointerEventPass.Initial) ?: return@awaitEachGesture
                if (up.uptimeMillis - down.uptimeMillis >= viewConfiguration.longPressTimeoutMillis)
                    return@awaitEachGesture
                origin = if (size.width > size.height * 1.6f) down.position else Offset.Unspecified
                burst = launch {
                    animate(0f, 1f, animationSpec = tween(RaysMillis, easing = easeOut)) { t, _ -> progress = t }
                }
            }
        }
    }
}

internal fun editScale(progress: Float): Float =
    if (progress <= .64f) .9f + .125f * (progress / .64f)
    else 1.025f - .025f * ((progress - .64f) / .36f)

@Composable
internal fun Modifier.spaceEntrance(motion: Boolean): Modifier {
    val progress = remember { Animatable(if (motion) 0f else 1f) }
    LaunchedEffect(motion) {
        if (!motion) progress.snapTo(1f)
        else if (progress.value < 1f) progress.animateTo(1f, tween(SpaceMillis, easing = entryEase))
    }
    return graphicsLayer {
        scaleX = .88f + .12f * progress.value
        alpha = .2f + .8f * progress.value
    }
}

internal fun Modifier.editBounce(progress: Animatable<Float, AnimationVector1D>?) =
    if (progress == null) this else graphicsLayer {
        val t = progress.value
        scaleX = editScale(t)
        scaleY = scaleX
        alpha = .4f + .6f * (t / .64f).coerceAtMost(1f)
    }

internal fun sendProgress(started: Long?, now: Long) =
    if (started == null) 0f else ((now - started).toFloat() / SendMillis).coerceIn(0f, 1f)

internal fun Modifier.sendEntrance(progress: Animatable<Float, AnimationVector1D>, direction: LayoutDirection) = graphicsLayer {
    val remaining = 1f - entryEase.transform(progress.value)
    val right = direction == LayoutDirection.Ltr
    transformOrigin = TransformOrigin(if (right) 1f else 0f, 1f)
    translationX = (if (right) 18.dp else (-18).dp).toPx() * remaining
    translationY = 24.dp.toPx() * remaining
    scaleX = 1f - .31f * remaining
    scaleY = scaleX
    alpha = 1f - .87f * remaining
}
