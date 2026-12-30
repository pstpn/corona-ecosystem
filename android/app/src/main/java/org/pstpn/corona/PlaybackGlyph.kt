package org.pstpn.corona

import android.animation.ValueAnimator
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

private const val MorphMillis = 240
private const val BreathMillis = 292
internal const val PlaybackPressMillis = 205

// Each side of the breath has its own easing, with the peak at 42% of the time.
internal fun playbackBreath(progress: Float): Float {
    val rise = if (progress <= .42f) chatEase.transform(progress / .42f)
    else 1f - chatEase.transform((progress - .42f) / .58f)
    return 1f + .11f * rise
}

// A mounted recording starts at its actual endpoint. Only a change in confirmed
// playback starts a transition, even if preparation briefly hides the glyph.
internal class PlaybackFeedback(initiallyPlaying: Boolean, val motion: Boolean) {
    private var playing = initiallyPlaying
    private var from = if (playing) 1f else 0f
    var shape by mutableFloatStateOf(from)
        private set
    var breath by mutableFloatStateOf(1f)
        private set
    var scale by mutableFloatStateOf(1f)
    var pressed by mutableStateOf(false)

    fun change(next: Boolean): Int {
        if (playing == next) return 0
        playing = next
        from = shape
        val duration = if (playing) BreathMillis else MorphMillis
        frame(if (motion) 0f else duration.toFloat())
        return if (motion) duration else 0
    }

    fun frame(elapsed: Float) {
        val progress = chatEase.transform((elapsed / MorphMillis).coerceIn(0f, 1f))
        shape = if (playing) from + (1f - from) * progress else from * (1f - progress)
        breath = if (playing) playbackBreath((elapsed / BreathMillis).coerceIn(0f, 1f)) else 1f
    }
}

@Composable
internal fun rememberPlaybackFeedback(source: Any, playing: Boolean, active: Boolean): PlaybackFeedback {
    val motion = active && ValueAnimator.areAnimatorsEnabled() &&
        LocalInputModeManager.current.inputMode != InputMode.Keyboard
    val feedback = remember(source, active, motion) { PlaybackFeedback(playing, motion) }
    LaunchedEffect(feedback, playing) {
        val duration = feedback.change(playing)
        if (duration > 0) animate(0f, duration.toFloat(), animationSpec = tween(duration, easing = LinearEasing)) {
            elapsed, _ -> feedback.frame(elapsed)
        }
    }
    return feedback
}

internal fun playbackPressScale(progress: Float, start: Float = 1f): Float =
    if (progress < .32f) start + (.944f - start) * (progress / .32f)
    else .944f + .056f * ((progress - .32f) / .68f)

// Observe the existing row gesture after the slider and menu have had first
// refusal. The row still owns activation, long presses and accessibility.
internal fun Modifier.playbackPress(feedback: PlaybackFeedback): Modifier = pointerInput(feedback) {
    coroutineScope {
        var rebound: Job? = null
        awaitEachGesture {
            awaitFirstDown()
            rebound?.cancel()
            if (feedback.motion) {
                val start = feedback.scale
                rebound = launch {
                    animate(0f, 1f, animationSpec = tween(PlaybackPressMillis, easing = chatEase)) { progress, _ ->
                        feedback.scale = playbackPressScale(progress, start)
                    }
                }
            } else feedback.pressed = true
            try {
                if (waitForUpOrCancellation() == null) {
                    rebound?.cancel()
                    feedback.scale = 1f
                }
            } finally {
                feedback.pressed = false
            }
        }
    }
}

// Matching vertices in the two halves of the play triangle and the pause bars.
// The halves overlap slightly at rest to avoid a hairline seam.
private val play = intArrayOf(
    4, 11, 6, 6, 10, 4, 15, 5, 53, 24, 53, 76, 15, 95, 10, 96, 6, 94, 4, 89,
    50, 22, 92, 43, 97, 46, 98, 50, 97, 54, 92, 57, 50, 78, 50, 67, 50, 50, 50, 34,
)
private val pause = intArrayOf(
    1, 13, 4, 8, 9, 6, 24, 6, 30, 10, 30, 90, 24, 94, 9, 94, 4, 92, 1, 87,
    64, 11, 69, 6, 85, 6, 90, 8, 93, 13, 93, 87, 89, 93, 84, 94, 69, 94, 64, 89,
)

@Composable
internal fun PlaybackGlyph(feedback: PlaybackFeedback, tint: Color) {
    Spacer(
        Modifier.size(28.dp).drawWithCache {
            val unit = size.width / 28f
            val path = Path()
            onDrawBehind {
                scale(feedback.scale * feedback.breath) {
                    val fraction = feedback.shape
                    path.reset()
                    for (i in play.indices step 2) {
                        val x = (5f + .19f * (play[i] + (pause[i] - play[i]) * fraction)) * unit
                        val y = (3f + .22f * (play[i + 1] + (pause[i + 1] - play[i + 1]) * fraction)) * unit
                        if (i == 0 || i == 20) path.moveTo(x, y) else path.lineTo(x, y)
                        if (i == 18 || i == 38) path.close()
                    }
                    drawPath(path, tint, alpha = if (feedback.pressed) .64f else 1f)
                }
            }
        },
    )
}
