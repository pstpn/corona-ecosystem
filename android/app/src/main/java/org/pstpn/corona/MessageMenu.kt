package org.pstpn.corona

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

// The movement of the list never writes snapshot state. Read the bounds
// only on a press, while the bubble and viewport are still attached.
internal class BubbleLocation {
    var coordinates: LayoutCoordinates? = null
}

internal class MessageAnchor {
    var root: LayoutCoordinates? = null
    private var target = 0L
    var viewport: IntSize = IntSize.Zero
        private set
    private var bounds: Rect? = null

    fun select(item: Obj, location: BubbleLocation?) {
        val window = root
        val row = location?.coordinates
        target = item.id
        viewport = window?.size ?: IntSize.Zero
        bounds =
            if (window?.isAttached == true && row?.isAttached == true)
                window.localBoundingBoxOf(row).takeUnless { it.isEmpty }
            else null
    }

    fun forItem(item: Obj): Rect? = bounds.takeIf { item.id == target }
}

internal val LocalMessageAnchor = staticCompositionLocalOf { MessageAnchor() }

internal data class MessagePlacement(val above: Boolean, val edge: Int, val room: Int)

internal fun messagePlacement(top: Int, bottom: Int, height: Int, gap: Int): MessagePlacement {
    val above = (top - gap).coerceIn(0, height)
    val below = (bottom + gap).coerceIn(0, height)
    return if (above >= height - below) MessagePlacement(true, above, above)
    else MessagePlacement(false, below, height - below)
}

@Composable
internal fun MessageMenu(
    hub: Hub,
    item: Obj,
    target: Rect,
    copy: (String) -> Unit,
    dismiss: () -> Unit,
) {
    val motion = interactionMotion()
    val entrance = remember(item) { Animatable(if (motion) 0f else 1f) }
    if (motion) LaunchedEffect(entrance) { entrance.animateTo(1f, tween(140, easing = LinearOutSlowInEasing)) }
    val draft = hub.history.draft
    val original = remember(item) { draft.text }
    if (draft.text != original || !hub.foreground || hub.currentMessage(item) == null) {
        SideEffect { if (hub.selected === item) dismiss() }
        return
    }
    BackHandler(onBack = dismiss)
    val viewport = LocalMessageAnchor.current.viewport
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // Rotation, a resized keyboard or a split window invalidates the tap
        // location. Do not leave destructive actions over a different row.
        if (viewport.width != constraints.maxWidth || viewport.height != constraints.maxHeight) {
            SideEffect { if (hub.selected === item) dismiss() }
            return@BoxWithConstraints
        }
        val density = LocalDensity.current
        val placement = messagePlacement(
            target.top.roundToInt(), target.bottom.roundToInt(), constraints.maxHeight,
            with(density) { 5.dp.roundToPx() },
        )
        val available = with(density) { placement.room.toDp() }
        val above = placement.above
        val left = !ownPost(hub.me.id, item.optLong("user"), item.text("source"))
        val alignment = when {
            above && left -> Alignment.BottomStart
            above -> Alignment.BottomEnd
            left -> Alignment.TopStart
            else -> Alignment.TopEnd
        }
        Box(
            Modifier.matchParentSize()
                .drawWithCache {
                    val tail = left == (layoutDirection == LayoutDirection.Ltr)
                    val big = CornerRadius(23.dp.toPx())
                    val small = CornerRadius(7.dp.toPx())
                    val hole = Path().apply {
                        addRoundRect(RoundRect(target, big, big, if (tail) big else small, if (tail) small else big))
                    }
                    onDrawBehind {
                        clipPath(hole, ClipOp.Difference) {
                            drawRect(Color.Black, alpha = .5f * entrance.value)
                        }
                    }
                }
                .clickable(
                    interactionSource = remember { MutableInteractionSource() }, indication = null,
                    onClickLabel = localCopy("Close"), onClick = dismiss,
                )
        )
        Surface(
            modifier = Modifier.align(alignment)
                .offset {
                    IntOffset(0, if (above) placement.edge - constraints.maxHeight else placement.edge)
                }
                .padding(horizontal = 16.dp, vertical = 4.dp)
                .width(minOf(324.dp, (maxWidth - 32.dp).coerceAtLeast(0.dp)))
                .heightIn(max = (available - 8.dp).coerceAtLeast(0.dp))
                .graphicsLayer {
                    alpha = entrance.value
                    translationY = (if (above) 5.dp else (-5).dp).toPx() * (1f - entrance.value)
                }
                .semantics { paneTitle = localCopy("Message actions") },
            color = ColorSheet,
            shape = RoundedCornerShape(21.dp),
            shadowElevation = 6.dp,
        ) {
            MessageActions(hub, item, copy, dismiss, anchored = true)
        }
    }
}
