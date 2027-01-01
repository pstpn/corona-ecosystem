package org.pstpn.corona

import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.TextureView
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.input.key.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

private val FilmInk = Color(0xFFE2E8F1)
private val FilmLine = Color(0xFFD7E9FF)
private val FilmBlack = Color(0xFF050609)

@Composable
internal fun InlineVideo(
    hub: Hub,
    modifier: Modifier = Modifier,
    file: Obj? = null,
    post: Long? = null,
    draft: AttachmentPreview? = null,
    actions: (() -> Unit)? = null,
) {
    val service = hub.service ?: return
    val space = hub.space.id
    val version = hub.navigation.addressVersion
    val id = file?.id
    val bytes = file?.optLong("size") ?: draft?.content?.size ?: return
    val created = file?.optLong("created") ?: 0L
    val name = file?.name ?: draft?.content?.name.orEmpty()
    val notes = LocalVoiceNotes.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val source = remember(service, space, version, id, bytes, created, post, draft) {
        VideoAttachment(service, space, version, id, bytes, created, post, draft?.content)
    }
    val player = remember(source, notes) { AttachmentVideoPlayer(context, hub, scope, source) }
    val state = if (post != null && id != null) notes.visible[id] else null
    var visible by remember(player) { mutableStateOf(false) }
    val enabled = source.available(hub) && notes.setup == null && (visible || player.expanded)
    DisposableEffect(player, enabled) {
        onDispose { notes.releaseVideo(player) }
    }
    var poster by remember(player) { mutableStateOf<VideoPoster?>(null) }
    var attempted by remember(player) { mutableStateOf(false) }
    LaunchedEffect(player, enabled, player.loading, player.ready) {
        if (player.loading || player.ready) attempted = true
        if (!enabled || id == null || attempted) return@LaunchedEffect
        // Skip a fast scroll. A failed range read never falls back to
        // fetching the movie until the viewer explicitly asks for it.
        delay(180)
        attempted = true
        try {
            poster = service.videoPoster(space, id, bytes)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // The name and controls remain available without a first frame.
        }
    }
    val picture = draft?.thumbnail ?: poster?.picture
    val aspect = player.tracks?.aspect ?: picture?.let { it.width.toFloat() / it.height } ?: (16f / 9f)
    val motion = interactionMotion()
    val transcript: (() -> Unit)? = if (file != null && post != null) {
        {
            player.fullScreen(notes, false)
            if (source.available(hub)) notes.toggle(file, post)
        }
    } else null
    val movement = if (!motion) Modifier else Modifier.animateContentSize(
        tween(if (state is Transcript.Result) 248 else 172, easing = chatEase),
    )
    val window = LocalWindowInfo.current.containerSize
    val height = with(LocalDensity.current) { window.height.toDp() }
    Column(
        modifier.fillMaxWidth().then(movement)
            .onGloballyPositioned { visible = !it.boundsInWindow().isEmpty },
    ) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val frame = videoFrameHeight(maxWidth.value, height.value, aspect).dp
            val area = Modifier.fillMaxWidth().height(frame).clip(RoundedCornerShape(20.dp))
            if (!player.expanded) VideoFrame(
                player, notes, picture, aspect, name, poster?.duration, state, transcript, actions, enabled, area,
            ) else Spacer(area.background(FilmBlack))
        }
        when (state) {
            is Transcript.Result -> TranscriptResult(state, motion, FilmInk, FilmLine)
            is Transcript.Problem -> Text(
                state.message, Modifier.padding(12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                color = Rose, style = MaterialTheme.typography.bodySmall,
            )
            else -> Unit
        }
    }
    if (player.expanded && enabled) {
        // A dialog hosted by a lazy row must survive a resize or an incoming
        // message. Release the pin as soon as the inline surface is restored.
        val container = LocalPinnableContainer.current
        DisposableEffect(container, player) {
            val handle = container?.pin()
            onDispose { handle?.release() }
        }
        fun exit() = player.fullScreen(notes, false)
        Dialog(
            onDismissRequest = ::exit,
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
        ) {
            VideoFrame(
                player, notes, picture, aspect, name, poster?.duration, state, transcript, null, true,
                Modifier.fillMaxSize().onPreviewKeyEvent {
                    if (it.key == Key.Escape && it.type == KeyEventType.KeyDown) {
                        exit()
                        true
                    } else false
                },
            )
        }
    }
}

internal enum class VideoAction(val label: String) {
    Open("Full screen"),
    Cancel("Cancel"),
    Pause("Pause video"),
    Play("Play video"),
}

internal fun videoAction(loading: Boolean, playing: Boolean, ready: Boolean, poster: Boolean) =
    when {
        loading -> VideoAction.Cancel
        playing -> VideoAction.Pause
        poster && !ready -> VideoAction.Open
        else -> VideoAction.Play
    }

internal fun videoFrameHeight(width: Float, screen: Float, aspect: Float): Float {
    val limit = if (aspect < 1f) minOf(screen * .49f, 470f) else minOf(screen * .65f, 490f)
    return (width / aspect.coerceAtLeast(.01f)).coerceIn(168f, maxOf(168f, limit))
}

private class VideoOutput(private val player: AttachmentVideoPlayer) : TextureView.SurfaceTextureListener {
    private var current: Surface? = null

    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
        release()
        current = Surface(texture).also(player::surface)
    }

    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        release()
        return true
    }

    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {}
    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {}

    fun release() {
        current?.let(player::detach)
        current = null
    }
}

@Composable
private fun VideoFrame(
    player: AttachmentVideoPlayer,
    notes: VoiceNotes,
    picture: ImageBitmap?,
    aspect: Float,
    name: String,
    duration: Int?,
    state: Transcript?,
    transcript: (() -> Unit)?,
    actions: (() -> Unit)?,
    enabled: Boolean,
    modifier: Modifier,
) {
    val action = videoAction(player.loading, player.playing, player.ready, poster = !player.expanded)
    val frame =
        if (!player.expanded && player.source.post == null) Modifier
        else Modifier.combinedClickable(
            enabled = enabled,
            role = Role.Button,
            onClickLabel = localCopy(action.label),
            onLongClick = actions,
            onLongClickLabel = if (actions != null) localCopy("Message actions") else null,
            onClick = {
                if (action == VideoAction.Open) player.fullScreen(notes, true)
                else player.toggle(notes)
            },
        )
    Box(modifier.background(FilmBlack).then(frame), contentAlignment = Alignment.Center) {
        if (picture != null && !player.ready)
            Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
        if (player.ready || player.loading) key(player) {
            AndroidView(
                factory = { context ->
                    TextureView(context).apply {
                        isOpaque = false
                        surfaceTextureListener = VideoOutput(player)
                    }
                },
                modifier = Modifier.aspectRatio(aspect).clearAndSetSemantics {},
                onRelease = {
                    (it.surfaceTextureListener as? VideoOutput)?.release()
                    it.surfaceTextureListener = null
                },
            )
        }
        if (player.failed || picture == null && !player.ready) {
            Column(
                Modifier.padding(start = 16.dp, end = 16.dp, bottom = 38.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(painterResource(R.drawable.ic_video), null, tint = FilmLine)
                Text(
                    if (player.failed) localCopy("Preview unavailable") else name,
                    color = Snow, maxLines = 2, overflow = TextOverflow.MiddleEllipsis,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = if (player.failed) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier,
                )
            }
        }
        VideoControls(
            player, notes, name, duration, state, transcript, actions, enabled,
            Modifier.align(Alignment.BottomCenter).graphicsLayer { alpha = if (enabled) 1f else .45f },
        )
    }
}

internal enum class VideoClock { Single, Stacked, Above }

internal fun videoClock(width: Float, font: Float, digits: Int, speech: Boolean): VideoClock {
    val controls = if (speech) 3 else 2
    val room = width - 16f - 48f * (controls + 1) - 5f * (controls + 1)
    if (room >= font * (digits * 2 + 3) * .64f) return VideoClock.Single
    return if (room >= font * digits * .64f && font <= 18f) VideoClock.Stacked else VideoClock.Above
}

@Composable
private fun VideoControls(
    player: AttachmentVideoPlayer,
    notes: VoiceNotes,
    name: String,
    posterDuration: Int?,
    state: Transcript?,
    transcript: (() -> Unit)?,
    actions: (() -> Unit)?,
    enabled: Boolean,
    modifier: Modifier,
) {
    val expanded = player.expanded
    val total = player.duration.takeIf { it > 0 } ?: posterDuration ?: 0
    val duration = recordingDurationLabel(total)
    val slider = remember(player, total) {
        SliderState(player.position.toFloat(), 0, 0f..maxOf(1, total).toFloat())
    }
    val feedback = rememberPlaybackFeedback(player, player.playing, enabled && !player.failed)
    val label = localCopy(videoAction(player.loading, player.playing, player.ready, poster = false).label)
    val font = with(LocalDensity.current) { 13.sp.toDp().value }
    val gradient = remember {
        Brush.verticalGradient(
            0f to Color(0x00020308), .5f to Color(0xCB010206), 1f to Color(0xF2010206),
        )
    }
    BoxWithConstraints(
        modifier.fillMaxWidth().background(gradient)
            .then(if (expanded) Modifier.safeDrawingPadding() else Modifier)
            .padding(top = 26.dp, bottom = 6.dp),
    ) {
        val mode = videoClock(maxWidth.value, font, duration.length, transcript != null)
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
            if (mode == VideoClock.Above) VideoTime(slider, total, mode, Modifier.padding(horizontal = 16.dp))
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Box(
                    Modifier.size(48.dp).clip(CircleShape)
                        .clickable(enabled = enabled, role = Role.Button) { player.toggle(notes) }
                        .playbackPress(feedback)
                        .semantics { contentDescription = "$label · $name" },
                    contentAlignment = Alignment.Center,
                ) {
                    if (player.loading)
                        CircularProgressIndicator(Modifier.size(20.dp), color = Color.White, strokeWidth = 2.dp)
                    else PlaybackGlyph(feedback, Color.White)
                }
                VideoPosition(player, slider, total, enabled, Modifier.weight(1f))
                if (mode != VideoClock.Above) VideoTime(slider, total, mode, Modifier)
                if (transcript != null)
                    TranscriptButton(state, feedback.motion, Color.White, enabled && !player.loading, transcript, actions)
                IconButton(
                    onClick = { player.fullScreen(notes, !expanded) },
                    enabled = enabled,
                    modifier = Modifier.size(48.dp).semantics {
                        contentDescription = localCopy(if (expanded) "Exit full screen" else "Full screen")
                    },
                ) { FullScreenMark(expanded) }
            }
        }
    }
}

@Composable
private fun VideoTime(slider: SliderState, total: Int, mode: VideoClock, modifier: Modifier) {
    val elapsed by remember(slider, total) { derivedStateOf { recordingPositionLabel(slider.value.toInt(), total) } }
    val text = when {
        total <= 0 -> recordingDurationLabel(null)
        mode == VideoClock.Stacked -> elapsed + "\n" + recordingDurationLabel(total)
        else -> elapsed + " / " + recordingDurationLabel(total)
    }
    Text(
        text, modifier.clearAndSetSemantics {}, color = Color.White, softWrap = false,
        style = MaterialTheme.typography.labelLarge.copy(
            fontSize = 13.sp, lineHeight = 17.sp, textDirection = TextDirection.Ltr,
            fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum",
        ),
    )
}

// A seek has no play/pause side effect. A duplicate release, keyboard
// acknowledgement or a cancelled drag cannot send a second decoder command.
internal class VideoSeekPreview(private val duration: Int) {
    var pending by mutableStateOf<Int?>(null)
        private set

    fun update(value: Float) {
        if (value.isFinite() && duration > 0) pending = value.toInt().coerceIn(0, duration)
    }

    fun finish(): Int? = pending.also { pending = null }

    fun cancel() {
        pending = null
    }
}

@Composable
private fun VideoPosition(
    player: AttachmentVideoPlayer,
    slider: SliderState,
    duration: Int,
    enabled: Boolean,
    modifier: Modifier,
) {
    val active = enabled && player.ready && duration > 0
    val preview = remember(slider) { VideoSeekPreview(duration) }
    LaunchedEffect(player, slider, active) {
        if (!active) preview.cancel()
        snapshotFlow { if (preview.pending != null) null else player.position }
            .collect { if (it != null) slider.value = it.toFloat() }
    }
    fun display(value: Float) {
        preview.update(value)
        slider.value = value
    }
    fun finish() {
        if (active) preview.finish()?.let(player::seek) else preview.cancel()
    }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Box(modifier.height(48.dp)) {
            Slider(
                state = slider,
                enabled = active,
                onValueChange = ::display,
                onValueChangeFinished = ::finish,
                modifier = Modifier.fillMaxSize().semantics {
                    contentDescription = localCopy("Video position")
                    if (duration > 0) stateDescription =
                        recordingPositionLabel(slider.value.toInt(), duration) + " / " + recordingDurationLabel(duration)
                },
                thumb = { Spacer(Modifier.size(11.dp).background(FilmLine, CircleShape)) },
                track = {
                    Canvas(Modifier.fillMaxWidth().height(4.dp)) {
                        val end = size.width * (slider.value / duration.coerceAtLeast(1)).coerceIn(0f, 1f)
                        val start = Offset(0f, center.y)
                        drawLine(Color.White.copy(alpha = .33f), start, Offset(size.width, center.y), size.height, StrokeCap.Round)
                        drawLine(FilmLine, start, Offset(end, center.y), size.height, StrokeCap.Round)
                    }
                },
            )
            if (active) MediaScrubLayer(
                owner = slider,
                preview = { display(it * duration) },
                commit = ::finish,
                cancel = {
                    slider.value = player.position.toFloat()
                    preview.cancel()
                },
            )
        }
    }
}

@Composable
private fun FullScreenMark(expanded: Boolean) {
    Canvas(Modifier.size(22.dp)) {
        val edge = size.width / 2f
        val reach = 5.5.dp.toPx()
        val inset = 2.5.dp.toPx()
        for (x in listOf(-1, 1)) for (y in listOf(-1, 1)) {
            val corner = edge - inset - if (expanded) reach else 0f
            val sign = if (expanded) 1f else -1f
            val point = center + Offset(x * corner, y * corner)
            val line = 1.8.dp.toPx()
            drawLine(Color.White, point, point + Offset(x * reach * sign, 0f), line, StrokeCap.Round)
            drawLine(Color.White, point, point + Offset(0f, y * reach * sign), line, StrokeCap.Round)
        }
    }
}
