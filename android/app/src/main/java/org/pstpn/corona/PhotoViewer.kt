package org.pstpn.corona

import android.os.SystemClock
import android.util.LruCache
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.round
import androidx.compose.ui.unit.toIntSize
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import kotlin.math.abs
import kotlinx.coroutines.*

internal class PhotoAnchor {
    var coordinates: LayoutCoordinates? = null
    var preview: ImageBitmap? = null

    fun bounds(): Rect? =
        coordinates?.takeIf { it.isAttached }?.boundsInWindow()?.takeIf { !it.isEmpty }
}

internal class PhotoPresentation {
    class Sample(val bitmap: ImageBitmap, val edge: Int)

    val cache =
        object : LruCache<String, Sample>(20 * 1024 * 1024) {
            override fun sizeOf(key: String, value: Sample) =
                value.bitmap.width * value.bitmap.height * 4
        }
    var source: PhotoAnchor? = null
}

internal val LocalPhotos = staticCompositionLocalOf { PhotoPresentation() }

private class PhotoMotion(
    private val scope: CoroutineScope,
    reduced: Boolean,
    private val close: () -> Unit,
) {
    private var reduce = reduced
    private var closing = false
    private var transition: Job? = null
    var progress by mutableFloatStateOf(if (reduce) 1f else 0f)
        private set

    var pull by mutableFloatStateOf(0f)
        private set

    var pose by mutableStateOf(PhotoPose())
        private set

    val zoomed
        get() = pose.zoom > 1.001f

    fun interrupt() {
        closing = false
        transition?.cancel()
    }

    // Keep the zoom and pan when changing from keyboard to touch or back.
    // If motion is disabled mid-dismissal, complete the requested action.
    fun setReduced(value: Boolean) {
        if (reduce == value) return
        reduce = value
        if (value) settle(closing)
    }

    fun settle(dismiss: Boolean, speed: Float = 0f) {
        interrupt()
        closing = dismiss
        if (reduce) {
            progress = if (dismiss) 0f else 1f
            pull = 0f
            if (dismiss) close()
            return
        }
        transition = scope.launch {
            val to = if (dismiss) 0f else 1f
            if (!dismiss && pull != 0f) {
                launch {
                    animate(pull, 0f, animationSpec = tween(196, easing = chatEase)) {
                        value,
                        _ ->
                        pull = value.coerceAtLeast(0f)
                    }
                }
            }
            if (progress != to) {
                val initial = if (dismiss) -(speed / 500f).coerceIn(0f, 5f) else 0f
                val spec = if (dismiss) spring<Float>(dampingRatio = 1f, stiffness = 510f)
                else tween((PhotoMillis * (1f - progress)).toInt(), easing = chatEase)
                animate(progress, to, initial, spec) {
                    value,
                    _ ->
                    progress = value.coerceIn(0f, 1f)
                }
            }
            if (dismiss) close()
        }
    }

    fun drag(delta: Float) {
        pull = (pull + delta / progress.coerceAtLeast(.12f)).coerceAtLeast(0f)
    }

    fun transform(viewport: PhotoViewport, focus: Offset, pan: Offset, scale: Float) {
        pose = viewport.transform(pose, focus, pan, scale)
    }

    fun toggleZoom(viewport: PhotoViewport, focus: Offset = viewport.size.center) {
        interrupt()
        val start = pose
        val target = if (zoomed) PhotoPose() else viewport.transform(pose, focus, Offset.Zero, 2.5f)
        transition = scope.launch {
            val begin = progress
            val offset = pull
            if (!reduce) {
                animate(0f, 1f, animationSpec = tween(CoronaStyle.transition)) { t, _ ->
                    pose =
                        PhotoPose(
                            start.zoom + (target.zoom - start.zoom) * t,
                            lerp(start.pan, target.pan, t),
                        )
                    progress = begin + (1f - begin) * t
                    pull = offset * (1f - t)
                }
            }
            pose = target
            progress = 1f
            pull = 0f
        }
    }
}

private suspend fun PointerInputScope.photoGestures(motion: PhotoMotion, image: () -> Size) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        val viewport = PhotoViewport(size.toSize(), image())
        motion.interrupt()
        var transform = motion.zoomed
        var dragging = false
        var released = false
        var speed = 0f
        var lastMove = down.uptimeMillis
        try {
            while (true) {
                val event = awaitPointerEvent()
                if (event.changes.none { it.pressed }) {
                    released = event.changes.any { it.changedToUp() }
                    break
                }
                if (event.changes.any { it.isConsumed }) break
                if (event.changes.count { it.pressed } > 1) transform = true
                val lead = event.changes.first()
                val delta = event.calculatePan()
                if (transform) {
                    if (
                        event.changes.size > 1 ||
                            (lead.position - down.position).getDistance() >
                                viewConfiguration.touchSlop
                    ) {
                        val focus = event.calculateCentroid(useCurrent = false)
                        if (focus.isSpecified)
                            motion.transform(viewport, focus, delta, event.calculateZoom())
                        event.changes.forEach { it.consume() }
                    }
                    continue
                }
                if (!dragging) {
                    val travel = lead.position - down.position
                    if (travel.getDistance() <= viewConfiguration.touchSlop) continue
                    if (travel.y <= abs(travel.x) && motion.pull <= 0f) break
                    dragging = true
                }
                motion.drag(delta.y)
                val elapsed = lead.uptimeMillis - lastMove
                speed = if (elapsed in 1..50) delta.y * 1000 / elapsed else 0f
                lastMove = lead.uptimeMillis
                lead.consume()
            }
        } finally {
            if (!released || SystemClock.uptimeMillis() - lastMove > 50L) speed = 0f
            val dismiss =
                dismissesPhoto(
                    motion.pull * motion.progress,
                    speed,
                    viewport.size.height,
                    density,
                    zoomed = transform,
                    cancelled = !released || !dragging,
                )
            motion.settle(dismiss, speed)
        }
    }
}

@Composable
internal fun PhotoViewer(hub: Hub, item: Obj, presentation: PhotoPresentation) {
    val client = hub.service ?: return
    val scope = rememberCoroutineScope()
    val origin = remember(item.id, presentation) { presentation.source }
    val path = hub.path + "/files/" + item.id
    val large = item.optLong("size") > maxPhotoBytes
    val reduced = !interactionMotion()
    val motion = remember(scope, hub, item.id) { PhotoMotion(scope, reduced, hub::close) }
    var image by remember(item.id) { mutableStateOf(origin?.preview) }
    var failed by remember(item.id) { mutableStateOf(false) }
    var attempt by remember(item.id) { mutableIntStateOf(0) }
    val zoomed by remember(motion) { derivedStateOf { motion.zoomed } }
    val save = LocalSave.current
    val area = remember { PhotoAnchor() }
    DisposableEffect(motion) {
        motion.settle(false)
        onDispose { motion.interrupt() }
    }
    SideEffect(motion, reduced) { motion.setReduced(reduced) }
    DisposableEffect(presentation) { onDispose { presentation.source = null } }
    LaunchedEffect(client, path, attempt) {
        if (large) return@LaunchedEffect
        failed = false
        val full = client.loadPhoto("$path?preview=1", 2304)
        if (full != null) image = full else failed = image == null
    }
    fun dismiss() = motion.settle(true)
    Dialog(
        onDismissRequest = ::dismiss,
        properties =
            DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect(window) { window?.setDimAmount(0f) }
        BackHandler(onBack = ::dismiss)
        val bitmap = image
        val natural = bitmap?.let { Size(it.width.toFloat(), it.height.toFloat()) }
        Column(
            Modifier.fillMaxSize()
                .onPreviewKeyEvent {
                    if (it.key == Key.Escape && it.type == KeyEventType.KeyDown) {
                        dismiss()
                        true
                    } else false
                }
                .drawBehind {
                    val reveal = motion.progress
                    val shade = 1f - (motion.pull / size.height).coerceIn(0f, .65f)
                    drawRect(Color.Black, alpha = reveal * shade)
                }
                .safeDrawingPadding()
                .semantics { paneTitle = item.name }
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = CoronaStyle.compact).graphicsLayer {
                    alpha = motion.progress
                },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
            ) {
                CloseSheet(::dismiss)
                Text(
                    item.name,
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                    color = Snow,
                )
                if (natural != null)
                    ZoomPhoto(zoomed) {
                        val size = area.coordinates?.takeIf { it.isAttached }?.size?.toSize()
                        if (size != null && size.width > 0 && size.height > 0)
                            motion.toggleZoom(PhotoViewport(size, natural))
                    }
                PhotoActions(hub, item)
            }
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                if (bitmap != null && natural != null) {
                    val dimensions by rememberUpdatedState(natural)
                    val mask = remember { Path() }
                    Canvas(
                        Modifier.fillMaxSize()
                            .onPlaced { area.coordinates = it }
                            .semantics { contentDescription = item.name }
                            .pointerInput(motion) {
                                detectTapGestures(
                                    onDoubleTap = {
                                        motion.toggleZoom(
                                            PhotoViewport(size.toSize(), dimensions),
                                            it,
                                        )
                                    }
                                )
                            }
                            .pointerInput(motion) { photoGestures(motion) { dimensions } }
                    ) {
                        val viewport = PhotoViewport(size, natural)
                        val reveal = motion.progress
                        val source =
                            if (reveal < 1f && !reduced) {
                                val offset = area.coordinates?.positionInWindow() ?: Offset.Zero
                                origin?.bounds()?.translate(-offset)
                            } else null
                        val target = viewport.frame(motion.pose)
                        val clip =
                            if (source != null) lerp(source, size.toRect(), reveal)
                            else size.toRect()
                        val frame =
                            (if (source != null) lerp(viewport.origin(source), target, reveal)
                                else target)
                                .translate(0f, motion.pull * reveal)
                        mask.reset()
                        val radius = if (source != null) 18.dp.toPx() * (1f - reveal) else 0f
                        mask.addRoundRect(RoundRect(clip, CornerRadius(radius)))
                        clipPath(mask) {
                            drawImage(
                                bitmap,
                                dstOffset = frame.topLeft.round(),
                                dstSize = frame.size.toIntSize(),
                                alpha = if (source == null) reveal else 1f,
                                filterQuality = FilterQuality.Medium,
                            )
                        }
                    }
                } else if (large || failed) {
                    Column(
                        Modifier.padding(CoronaStyle.inset),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
                    ) {
                        Text(
                            if (large) localCopy("This photo is too large to preview.")
                            else localCopy("Could not display this photo."),
                            color = Quiet,
                        )
                        if (!large) TextButton(onClick = { attempt++ }) { Text(localCopy("Retry")) }
                        Button(onClick = { save(path, item.name) }) { Text(localCopy("Save file")) }
                    }
                } else CircularProgressIndicator(color = Pearl)
            }
        }
    }
}

@Composable
private fun ZoomPhoto(zoomed: Boolean, activate: () -> Unit) {
    IconButton(
        onClick = activate,
        modifier =
            Modifier.size(CoronaStyle.minimumTarget).pressRays(enabled = !zoomed).semantics {
                contentDescription = if (zoomed) localCopy("Zoom out") else localCopy("Zoom in")
            },
    ) {
        Canvas(Modifier.size(24.dp)) {
            val unit = size.width / 24f
            val center = Offset(10f, 10f) * unit
            val width = 1.8f * unit
            fun line(x: Float, y: Float, u: Float, v: Float) =
                drawLine(Snow, Offset(x, y) * unit, Offset(u, v) * unit, width, StrokeCap.Round)
            drawCircle(
                Snow,
                7f * unit,
                center,
                style = androidx.compose.ui.graphics.drawscope.Stroke(width),
            )
            line(15f, 15f, 21f, 21f)
            line(7f, 10f, 13f, 10f)
            if (!zoomed) line(10f, 7f, 10f, 13f)
        }
    }
}

@Composable
private fun PhotoActions(hub: Hub, item: Obj) {
    var menu by remember { mutableStateOf(false) }
    val save = LocalSave.current
    val context = LocalContext.current
    val client = hub.service ?: return
    Box {
        IconButton(onClick = { menu = true }, modifier = Modifier.size(CoronaStyle.minimumTarget).pressRays()) {
            Icon(Icons.Outlined.MoreVert, localCopy("More actions"), tint = Snow)
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(
                text = { Text(localCopy("Save file")) },
                enabled = !hub.busy,
                onClick = {
                    menu = false
                    save(hub.path + "/files/" + item.id, item.name)
                },
            )
            if (!client.nearby)
                DropdownMenuItem(
                    text = { Text(localCopy("Share link")) },
                    onClick = {
                        menu = false
                        share(
                            context,
                            client.origin + "/drive?space=" + hub.space.id + "&file=" + item.id,
                        )
                    },
                )
            if (hub.owner || item.optLong("user") == hub.me.id)
                DropdownMenuItem(
                    text = {
                        Text(localCopy("Delete file"), color = MaterialTheme.colorScheme.error)
                    },
                    onClick = {
                        menu = false
                        hub.panel("deleteFile", item)
                    },
                )
        }
    }
}
