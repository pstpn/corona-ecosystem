package org.pstpn.corona

import android.text.format.Formatter
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*

internal val Apricot = Color(0xFFFFAB73)

internal enum class RecordingStyle(
    val surface: Color,
    val ink: Color,
    val cloud: Color,
    val waveform: Color,
    val played: Color,
    val glyph: Color,
    val shape: RoundedCornerShape,
) {
    Voice(
        Color(0xFF1B222A), Color(0xFFF2F5FC), Color(0xFFD9E3EB), Color(0xFF92BBD7),
        Color.White, Color(0xFFE3F2FF), RoundedCornerShape(32.dp),
    ),
    File(
        Color(0xFFD5E7F2), Color(0xFF122A3A), Color(0xFF264C64), Color(0xFF305673),
        Color(0xFF8A4319), Color(0xFFEBF9FF), RoundedCornerShape(23.dp),
    ),
}

internal fun recordingStyle(voice: Boolean) = if (voice) RecordingStyle.Voice else RecordingStyle.File
internal val RecordingWidth = 356.dp

internal fun transcriptAction(state: Transcript?) = when (state) {
    null -> "Transcribe"
    is Transcript.Pending -> "Cancel"
    else -> "Hide transcript"
}

internal fun stackRecordingTitle(width: Float, time: Float, transcript: Boolean, fontScale: Float): Boolean {
    val controls = 30f + 49f + time + 14f + if (transcript) 55f else 0f
    return width - controls < 64f * fontScale.coerceIn(1f, 1.5f)
}

@Composable
internal fun VoiceNote(
    hub: Hub,
    file: Obj,
    post: Long,
    notes: VoiceNotes,
    modifier: Modifier,
    motion: Boolean,
    actions: () -> Unit,
) {
    val style = recordingStyle(file.optBoolean("voice"))
    val state = notes.visible[file.id]
    val track = notes.audio.current?.takeIf { it.id == file.id }
    val movement = if (!motion) Modifier else Modifier.animateContentSize(
        tween(if (state is Transcript.Result) 248 else 172, easing = chatEase),
    )
    Column(modifier.fillMaxWidth().then(movement)) {
        RecordingRow(
            file.id, file.name, file.optLong("size"), notes.audio, track,
            preview = remember(file) { AudioPreview.read(file) },
            style = style, motion = motion,
            menuActions = { close -> RecordingOptions(hub, file, close, notes, post) },
        ) {
            TranscriptButton(state, motion, style.cloud, hub.chatActive, { notes.toggle(file, post) }, actions)
        }
        when (state) {
            is Transcript.Result -> TranscriptResult(state, motion, style.ink, style.cloud)
            is Transcript.Problem -> RecordingError(state.message, style)
            else -> Unit
        }
    }
}

@Composable
internal fun TranscriptButton(
    state: Transcript?,
    motion: Boolean,
    tint: Color,
    enabled: Boolean,
    toggle: () -> Unit,
    actions: (() -> Unit)?,
) {
    val expanded = state != null && state !is Transcript.Pending
    val underline = animateFloatAsState(
        targetValue = if (expanded) 1f else 0f,
        animationSpec = if (motion) tween(CoronaStyle.transition, easing = chatEase) else snap(),
        label = "Transcript underline",
    )
    val label = localCopy(transcriptAction(state))
    Box(
        Modifier.size(48.dp).clip(CircleShape)
            .combinedClickable(
                role = Role.Button,
                enabled = enabled,
                onClick = toggle,
                onLongClick = actions,
                onLongClickLabel = if (actions != null) localCopy("Voice message options") else null,
            )
            .pressRays(tint, enabled && state == null)
            .drawBehind {
                val width = 17.dp.toPx() * underline.value
                if (width > 0f && state !is Transcript.Pending) {
                    val stroke = 1.75.dp.toPx()
                    drawRoundRect(
                        tint,
                        topLeft = Offset(center.x - width / 2f, size.height - 8.dp.toPx() - stroke),
                        size = Size(width, stroke),
                        cornerRadius = CornerRadius(stroke / 2f),
                    )
                }
            }
            .semantics {
                contentDescription = label
                if (state is Transcript.Pending) stateDescription = localCopy(state.status)
            },
        contentAlignment = Alignment.Center,
    ) {
        if (state is Transcript.Pending)
            CircularProgressIndicator(Modifier.size(21.dp), color = tint, strokeWidth = 2.dp)
        else Icon(painterResource(R.drawable.voice_text), null, tint = tint)
    }
}

@Composable
private fun RecordingError(message: String, style: RecordingStyle) {
    Text(
        message,
        Modifier.padding(start = 17.dp, end = 17.dp, bottom = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
        color = if (style == RecordingStyle.File) style.played else Rose, style = MaterialTheme.typography.bodySmall,
    )
}

private data class RecordingMeasurement(val duration: Int, val peaks: FloatArray?)

@Composable
internal fun RecordingRow(
    source: Any,
    name: String,
    bytes: Long,
    audio: RecordingPlayer,
    track: RecordingTrack?,
    modifier: Modifier = Modifier,
    preview: AudioPreview? = null,
    style: RecordingStyle = RecordingStyle.File,
    motion: Boolean = true,
    enabled: Boolean = true,
    menu: MutableState<Boolean> = remember(source) { mutableStateOf(false) },
    menuActions: @Composable (close: () -> Unit) -> Unit = {},
    trailing: (@Composable () -> Unit)? = null,
) {
    val playable = enabled && audio.playbackAllowed
    val feedback = rememberPlaybackFeedback(source, track?.playing == true, playable && motion && track?.failed != true)
    val prepared = track?.takeIf { it.ready && it.duration > 0 }
    // Retain just the measurements while another row owns playback. The
    // authorized audio bytes and the player never outlive their session.
    var measured by remember(audio, source, bytes) { mutableStateOf<RecordingMeasurement?>(null) }
    val duration = prepared?.duration ?: measured?.duration ?: preview?.durationMs
    val peaks = prepared?.peaks ?: measured?.takeIf { it.duration == duration }?.peaks
        ?: preview?.takeIf { it.durationMs == duration }?.peaks
    if (prepared != null) SideEffect(prepared, prepared.peaks) {
        measured = RecordingMeasurement(prepared.duration, prepared.peaks)
    }
    val slider = prepared?.let { active ->
        remember(active) { SliderState(active.position.toFloat(), 0, 0f..active.duration.toFloat()) }
    }
    var scrub by remember(slider) { mutableStateOf<Boolean?>(null) }

    val file = style == RecordingStyle.File

    @Composable
    fun Timeline(area: Modifier) {
        if (prepared == null || slider == null) RecordingPlaceholder(peaks, style, area)
        else RecordingPosition(prepared, slider, audio, peaks, style, playable, feedback.motion, area) { scrub = it }
    }

    @Composable
    fun Play() {
        Box(
            Modifier.graphicsLayer { alpha = if (playable) 1f else .38f }
                .then(if (file) Modifier.size(49.dp).background(Color(0xFF152838), CircleShape) else Modifier.size(48.dp))
                .clearAndSetSemantics {},
            contentAlignment = Alignment.Center,
        ) {
            if (track?.loading == true)
                CircularProgressIndicator(Modifier.size(20.dp), color = style.glyph, strokeWidth = 2.dp)
            else PlaybackGlyph(feedback, style.glyph)
        }
    }

    @Composable
    fun Time(width: Dp) {
        RecordingTimeButton(name, bytes, duration, slider, scrub, width, style, enabled, menu, menuActions)
    }

    BoxWithConstraints(modifier.fillMaxWidth()) {
        val density = LocalDensity.current
        val press = if (playable) Modifier.playbackPress(feedback) else Modifier
        if (file) {
            val time = with(density) { 15.sp.toDp() * 3.45f }.coerceIn(52.dp, 86.dp)
            val stacked = stackRecordingTitle(maxWidth.value, time.value, trailing != null, density.fontScale)
            @Composable
            fun Title(area: Modifier) {
                Text(
                    recordingTitle(name), area.clearAndSetSemantics {},
                    style = MaterialTheme.typography.titleMedium.copy(
                        fontWeight = FontWeight.SemiBold, fontSize = 19.sp, letterSpacing = (-.035).em,
                    ),
                    color = style.ink, maxLines = if (stacked) 2 else 1, overflow = TextOverflow.MiddleEllipsis,
                )
            }
            Column(
                Modifier.fillMaxWidth().padding(start = 15.dp, end = 15.dp, top = 13.dp, bottom = 7.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (stacked) Title(Modifier.fillMaxWidth())
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 49.dp).then(press),
                    horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (!stacked) Title(Modifier.weight(1f))
                    Time(time)
                    trailing?.invoke()
                    Play()
                }
                Timeline(Modifier.fillMaxWidth())
            }
        } else {
            // Reserve the same targets before and after preparation. In a
            // split window keep the timeline below 48 dp touch targets.
            val reserved = if (trailing == null) 131.dp else 183.dp
            val compact = maxWidth < reserved + CoronaStyle.minimumTarget
            val nominal = with(density) { 16.sp.toDp() }
            val timeWidth = (nominal * 3f).coerceIn(48.dp, (maxWidth - reserved).coerceAtLeast(48.dp))
            Column {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 64.dp).then(press)
                        .padding(start = 5.dp, end = 10.dp, top = 8.dp, bottom = if (compact) 0.dp else 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = if (compact) Arrangement.SpaceBetween else Arrangement.spacedBy(4.dp),
                ) {
                    Play()
                    Time(timeWidth)
                    if (!compact) Timeline(Modifier.weight(1f))
                    trailing?.invoke()
                }
                if (compact) Timeline(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp))
            }
        }
    }
    if (track?.failed == true) RecordingError(localCopy("Couldn’t load the recording."), style)
}

internal fun voiceTime(ms: Int): String = recordingTime(ms.coerceAtLeast(0) / 1000)

private fun recordingTime(seconds: Int) =
    (seconds / 60).toString() + ":" + (seconds % 60).toString().padStart(2, '0')

internal fun recordingDurationLabel(ms: Int?): String =
    if (ms == null || ms <= 0) "–:––" else recordingTime(((ms + 500L) / 1000L).toInt().coerceAtLeast(1))

internal fun recordingPositionLabel(position: Int, duration: Int): String =
    if (position >= duration) recordingDurationLabel(duration) else voiceTime(position)

@Composable
private fun RecordingTimeButton(
    name: String,
    bytes: Long,
    duration: Int?,
    slider: SliderState?,
    scrub: Boolean?,
    width: Dp,
    style: RecordingStyle,
    enabled: Boolean,
    menu: MutableState<Boolean>,
    actions: @Composable (close: () -> Unit) -> Unit,
) {
    val context = LocalContext.current
    val total = if (duration != null && duration > 0) recordingDurationLabel(duration)
        else remember(context, name, bytes) {
            recordingFormat(name) ?: Formatter.formatShortFileSize(context, bytes)
        }
    val label = if (scrub != null && slider != null && duration != null) {
        val elapsed by remember(slider, duration) {
            derivedStateOf { recordingPositionLabel(slider.value.toInt(), duration) }
        }
        elapsed
    } else total
    val options = localCopy("Voice message options")
    val density = LocalDensity.current
    val nominal = with(density) { (if (style == RecordingStyle.File) 15.sp else 16.sp).toDp() }
    val font = minOf(nominal, width / (.61f * maxOf(4, total.length)))
    Box {
        Box(
            Modifier.width(width).heightIn(min = maxOf(48.dp, nominal * 2.8f))
                .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
                .clickable(enabled = enabled, role = Role.Button) { menu.value = true }
                .semantics {
                    contentDescription = if (style == RecordingStyle.Voice) "$options · $total"
                        else "$options · $name · $total"
                },
            contentAlignment = Alignment.Center,
        ) {
            Text(
                label, Modifier.clearAndSetSemantics {},
                color = style.ink,
                maxLines = 1,
                style = MaterialTheme.typography.titleMedium.copy(
                    fontSize = with(density) { font.toSp() },
                    lineHeight = with(density) { (font * 1.25f).toSp() },
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = (-.03).em,
                    fontFeatureSettings = "tnum",
                    textDirection = androidx.compose.ui.text.style.TextDirection.Ltr,
                ),
            )
            if (scrub == true) Text(
                "⅕", Modifier.align(Alignment.BottomCenter).clearAndSetSemantics {},
                color = style.cloud,
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = with(density) { (font * .68f).toSp() },
                    lineHeight = with(density) { (font * .75f).toSp() },
                ),
            )
        }
        DropdownMenu(
            expanded = enabled && menu.value,
            onDismissRequest = { menu.value = false },
            shape = RoundedCornerShape(CoronaStyle.radius),
            containerColor = Panel,
        ) {
            Column(Modifier.widthIn(min = 180.dp, max = 288.dp).padding(horizontal = 16.dp, vertical = 8.dp)) {
                if (style == RecordingStyle.File && name.isNotBlank())
                    Text(name, color = Snow, style = MaterialTheme.typography.titleSmall)
                Text(
                    remember(bytes, context) { Formatter.formatShortFileSize(context, bytes) },
                    color = Quiet,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            actions { menu.value = false }
        }
    }
}
