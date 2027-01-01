package org.pstpn.corona

import android.animation.ValueAnimator
import android.os.SystemClock
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.abs
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun Chat(hub: Hub) {
    key(hub.channel) {
        Conversation(hub)
    }
}

@Composable
private fun Conversation(hub: Hub) {
    val history = hub.history
    val reading = history.reading
    val draft = history.draft
    val outgoing by remember(draft, history) { derivedStateOf { draft.localRows(history.messages) } }
    val waiting = history.messages.isEmpty() && !reading.following && history.target == null
    val list =
        remember(reading, history, waiting) {
            val initial =
                if (reading.following || waiting) 0
                else outgoing.size + reading.reverseIndex(history.messages) { it.id }
            LazyListState(initial, if (reading.following || waiting) 0 else reading.offset)
        }
    val attachments = remember(hub.snapshot, hub) { ChatAttachments(hub) }
    val scope = rememberCoroutineScope()
    val recordings = LocalVoiceNotes.current
    SideEffect(recordings, attachments, history.messages, hub.navigation.addressVersion) {
        recordings.prune()
    }
    // Keep the list and the draft mounted even if the original row scrolls offscreen.
    recordings.setup?.let { request ->
        if (hub.chatActive || !hub.foreground && hub.tab == Destination.Chat) {
            SpeechPreferences(
                hub,
                dismiss = { recordings.dismiss(request) },
                engine = recordings.engine,
                onInstalled = { recordings.resume(request) },
            )
        } else SideEffect(request) { recordings.dismiss(request) }
    }
    val threshold = with(LocalDensity.current) { 54.dp.roundToPx() }
    val newest = history.messages.lastOrNull()?.id
    val reduced = remember(hub.foreground) { !ValueAnimator.areAnimatorsEnabled() }
    val motion = !reduced && interactionMotion() && hub.chatActive && !recordings.coversChat
    val pull = remember(reading) { ReplyPull() }
    val change = history.change
    val initialChange = remember(history, reading) { history.change }
    val progress =
        remember(change, initialChange, motion) {
            if (change == null || change === initialChange || !motion) null
            else Animatable(if (change.sent) sendProgress(change.departure, SystemClock.uptimeMillis()) else 0f)
        }
    val removing = if (hub.screen == "deletePost") hub.selected.id else null
    LaunchedEffect(change, progress) {
        if (change == null) return@LaunchedEffect
        try {
            if (hub.chatActive && progress != null && progress.value < 1f) {
                val spec = when {
                    change.sent -> tween<Float>((SendMillis * (1f - progress.value)).toInt(), easing = LinearEasing)
                    change.kind == MessageChangeKind.Edit -> tween(EditMillis, easing = easeOut)
                    else -> tween(CoronaStyle.response, easing = chatEase)
                }
                progress.animateTo(1f, spec)
            }
        } finally {
            history.finishMotion(change)
        }
    }
    var highlighted by remember { mutableLongStateOf(0L) }
    val atEnd by
        remember(list) {
            derivedStateOf {
                list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset <= 4
            }
        }

    fun rememberPosition() {
        if (reading.following) return
        val index = list.firstVisibleItemIndex
        val item = list.layoutInfo.visibleItemsInfo.firstOrNull { it.index == index }
        reading.message = item?.key as? Long ?: return
        reading.offset = list.firstVisibleItemScrollOffset
    }

    DisposableEffect(reading, list) { onDispose { rememberPosition() } }

    // Only the reader can leave follow mode. New rows and keyboard resizes
    // also change visible indices, without indicating a scroll gesture.
    LaunchedEffect(list, threshold) {
        snapshotFlow {
            list.isScrollInProgress to
                (list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > threshold)
        }
            .collect { (moving, away) ->
                if (away && history.target == null) {
                    if (moving) reading.userScrolled()
                    rememberPosition()
                }
            }
    }

    fun followLatest() {
        if (!reading.following) {
            reading.following = true
            list.requestScrollToItem(0)
        }
    }

    SideEffect(list, newest, outgoing.firstOrNull()?.message?.clientId) {
        if (history.inArchive || history.target != null) return@SideEffect
        if (newest == null) {
            if (reading.following && outgoing.isNotEmpty()) list.requestScrollToItem(0)
            return@SideEffect
        }
        val previous = reading.newest
        val arrived = previous != null && previous < newest
        val covered = recordings.coversChat ||
            (!hub.chatActive && hub.attachment?.voice != true && hub.attachment?.step != AttachmentStep.Send)
        if (reading.following && arrived && covered) {
            // Keep the source in place while another surface covers the chat.
            reading.following = false
            rememberPosition()
        }
        if (reading.following) list.requestScrollToItem(0)
        else if (previous != null && previous < newest && history.hasIncomingAfter(previous, hub.me.id))
            reading.unread = true
        reading.newest = newest
    }

    LaunchedEffect(history.target) {
        val target = history.target ?: return@LaunchedEffect
        try {
            val index = history.reveal(hub.client, hub.channel, target)
            if (index >= 0 && history.target === target) {
                val position = index + draft.localRows(history.messages).size
                reading.following = position == 0 && !history.inArchive
                list.scrollToItem(position)
                if (!reading.following) {
                    reading.message = target.id
                    reading.offset = 0
                }
                highlighted = target.id
            }
        } catch (e: Exception) {
            hub.issue(e)
        } finally {
            if (history.target === target) history.target = null
        }
    }
    LaunchedEffect(highlighted) {
        if (highlighted != 0L) {
            delay(CoronaStyle.transition.toLong())
            highlighted = 0L
        }
    }

    LaunchedEffect(list, newest, recordings) {
        snapshotFlow {
            when {
                !atEnd || history.inArchive || history.target != null ||
                    recordings.coversChat || !hub.chatActive -> null
                newest != null && history.caughtUp && hub.online &&
                    list.layoutInfo.visibleItemsInfo.any { it.key == newest } -> newest
                // A burst of outgoing rows may fill the visible window.
                // Follow the bottom without acknowledging a hidden post.
                draft.sending || draft.failed.isNotEmpty() -> 0L
                else -> null
            }
        }
            .collect { visible ->
                if (visible != null) {
                    reading.following = true
                    if (visible != 0L) {
                        reading.unread = false
                        runCatching { hub.readThrough(visible) }
                    }
                }
            }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val compact = maxHeight < 320.dp
        val inlineReply = compact && maxWidth >= 500.dp
        val preview =
            pull.takeIf { motion && !inlineReply && draft.edit == null && draft.reply == null }
        val inset = if (compact) CoronaStyle.gap else 16.dp
        val available = (maxWidth - inset * 2).coerceAtLeast(CoronaStyle.minimumTarget)
        val largeText = LocalDensity.current.fontScale > 1.3f
        val textWidth = minOf(520.dp, available * if (largeText) .94f else .84f)
        val mediaWidth = minOf(480.dp, available * .96f)
        val messages = history.messages.asReversed()
        Column(Modifier.fillMaxSize()) {
            LazyColumn(
                state = list,
                reverseLayout = true,
                modifier = Modifier.weight(1f).fillMaxWidth().clipToBounds(),
                contentPadding =
                    PaddingValues(
                        horizontal = inset,
                        vertical = if (compact) CoronaStyle.compact else CoronaStyle.gap,
                    ),
                verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.Bottom),
            ) {
                itemsIndexed(
                    outgoing,
                    key = { _, send -> "outgoing-" + send.message.clientId },
                    contentType = { _, send -> if (send.problem == null) "outgoing" else "failure" },
                ) { index, send ->
                    if (send.problem != null) {
                        val address = hub.channel
                        FailedMessage(draft, send, hub.canCompose(draft, address) && draft.canRetry(send)) {
                            hub.sendMessage(draft, address, ::followLatest, send)
                        }
                    } else {
                        val previous = outgoing.getOrNull(index + 1)
                        val continued =
                            if (previous != null) previous.problem == null
                            else messages.firstOrNull()?.let { post ->
                                sameMessageSeries(
                                    System.currentTimeMillis() - post.optLong("created"),
                                    hub.me.id == post.optLong("user"),
                                    post.text("source").isEmpty(),
                                )
                            } == true
                        PendingBubble(send, textWidth, motion, compact, continued, hub.direct)
                    }
                }
                itemsIndexed(
                    messages,
                    key = { _, message -> message.id },
                    contentType = { _, _ -> "message" },
                ) { index, message ->
                    // Keep the date and post under one key so search and quotes
                    // can keep using the message index from ChatHistory.
                    val previous = messages.getOrNull(index + 1)
                    val divider = messageDate(message, previous)
                    val series =
                        divider == null &&
                            previous != null &&
                            sameMessageSeries(
                                message.optLong("created") - previous.optLong("created"),
                                message.optLong("user") == previous.optLong("user") &&
                                    message.name == previous.name,
                                message.text("source") == previous.text("source"),
                            )
                    // The list already follows the newest key. Only close a
                    // gap after a removal or a size-changing edit.
                    val placement =
                        if (reduced) Modifier
                        else
                            Modifier.animateItem(
                                fadeInSpec = null,
                                placementSpec =
                                    if (progress != null && change?.kind != MessageChangeKind.Arrival)
                                        tween(CoronaStyle.response, easing = chatEase)
                                    else snap(),
                                fadeOutSpec =
                                    if (removing == message.id) tween(CoronaStyle.response)
                                    else null,
                            )
                    Column(placement.fillMaxWidth()) {
                        if (divider != null) MessageDay(divider)
                        val accent =
                            if (change?.id != message.id || progress == null) Modifier
                            else
                                when (change.kind) {
                                    MessageChangeKind.Arrival ->
                                        if (change.sent) Modifier.sendEntrance(progress, LocalLayoutDirection.current)
                                        else Modifier.graphicsLayer {
                                            val remaining = 1f - progress.value
                                            alpha = 1f - .65f * remaining
                                            translationY = CoronaStyle.compact.toPx() * remaining
                                            scaleX = 1f - .045f * remaining
                                            scaleY = scaleX
                                        }
                                    MessageChangeKind.Edit -> Modifier.editBounce(progress)
                                    MessageChangeKind.Removal -> Modifier
                                }
                        Post(
                            hub,
                            message,
                            highlighted == message.id,
                            series,
                            textWidth,
                            mediaWidth,
                            attachments,
                            recordings,
                            preview,
                            motion,
                            accent,
                        )
                    }
                }
                if (messages.isEmpty() && outgoing.isEmpty() && !hub.paused) {
                    item(key = "empty", contentType = "notice") {
                        when {
                            !hub.online ->
                                TextButton(onClick = hub::reconnect, enabled = !hub.retrying) {
                                    Text(localCopy("Retry"))
                                }
                            history.state == HistoryState.Loading ->
                                LinearProgressIndicator(Modifier.fillMaxWidth(), color = Sky)
                            history.state == HistoryState.Failed ->
                                TextButton(onClick = { hub.run { hub.refresh() } }) {
                                    Text(localCopy("Retry"))
                                }
                            else ->
                                Text(
                                    localCopy("Start the conversation"),
                                    color = Quiet,
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                        }
                    }
                }
                if (history.hasEarlier) {
                    item(key = "earlier", contentType = "earlier") {
                        TextButton(onClick = { hub.run { hub.refresh(HistoryUpdate.Older) } }) {
                            Text(localCopy("Earlier messages"))
                        }
                    }
                }
            }
            if (!reading.following || history.inArchive) {
                FilledTonalButton(
                    onClick = {
                        scope.launch {
                            try {
                                if (history.inArchive) {
                                    val anchor = reading.anchor()
                                    history.load(hub.client, hub.channel, HistoryUpdate.Latest) {
                                        hub.chatActive && history.target == null && anchor.unchanged(history.reading)
                                    }
                                    if (history.inArchive || history.reading !== reading) return@launch
                                }
                                list.scrollToItem(0)
                                reading.following = true
                                reading.unread = false
                            } catch (e: Exception) {
                                hub.issue(e)
                            }
                        }
                    },
                    modifier =
                        Modifier.align(Alignment.CenterHorizontally).semantics {
                            liveRegion = LiveRegionMode.Polite
                        },
                ) {
                    Icon(Icons.Outlined.KeyboardArrowDown, null)
                    Spacer(Modifier.width(CoronaStyle.compact))
                    Text(
                        if (reading.unread || history.newWhileReading) localCopy("New messages")
                        else localCopy("Jump to latest"),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            MessageComposer(hub, compact, inlineReply, pull, motion, ::followLatest)
        }
    }
}

@Composable
private fun messageDate(post: Obj, older: Obj?): String? {
    val created = post.optLong("created")
    val previous = older?.optLong("created")
    return remember(created, previous) {
        val zone = ZoneId.systemDefault()
        val day = Instant.ofEpochMilli(created).atZone(zone).toLocalDate()
        if (previous == null && day == java.time.LocalDate.now(zone)) null
        else if (previous != null && Instant.ofEpochMilli(previous).atZone(zone).toLocalDate() == day)
            null
        else day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    }
}

@Composable
private fun MessageDay(label: String) {
    Box(
        Modifier.fillMaxWidth().padding(vertical = CoronaStyle.compact),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Quiet, style = MaterialTheme.typography.labelMedium)
    }
}

internal fun sameMessageSeries(
    interval: Long,
    sameUser: Boolean,
    sameSource: Boolean,
) = interval in 0 until 180_000 && sameUser && sameSource

internal fun commitsDrag(distance: Float, velocity: Float, threshold: Float, density: Float) =
    velocity >= -200f * density &&
        (distance >= threshold || distance >= 22f * density && velocity > 700f * density)

internal val chatEase = CubicBezierEasing(.16f, .88f, .25f, 1f)

internal fun replyDistance(raw: Float, threshold: Float) =
    if (raw <= threshold) raw.coerceAtLeast(0f) else threshold + (raw - threshold) * .18f

// Starting a second drag from an already resisted distance must preserve the
// pixel under the finger. Apply resistance exactly once.
internal fun replyTravel(distance: Float, threshold: Float) =
    if (distance <= threshold) distance.coerceAtLeast(0f)
    else threshold + (distance - threshold) / .18f

internal class ReplyPull {
    var quote by mutableStateOf<Reply?>(null)
        private set
    var fraction by mutableFloatStateOf(0f)
        private set

    fun drag(candidate: Reply, progress: Float) {
        quote = candidate
        fraction = progress.coerceIn(0f, 1f)
    }

    fun settle(id: Long, progress: Float) {
        if (quote?.id != id) return
        fraction = progress.coerceIn(0f, 1f)
        if (fraction == 0f) quote = null
    }
}

// Either side of the conversation can be pulled towards the center.
internal fun commitsReply(
    start: Float,
    travel: Float,
    velocity: Float,
    threshold: Float,
    density: Float,
): Boolean {
    val sign = if (travel < 0f) -1f else 1f
    return (travel - start) * sign > 0f &&
        commitsDrag(replyDistance(abs(travel), threshold), velocity * sign, threshold, density)
}

// Choose an axis once, before either the bubble or the scrolling list moves.
// Measure from the original down, subtracting touch slop on the first frame.
internal class ReplyDrag(
    initial: Float,
    private val threshold: Float,
    private val slop: Float,
    private val density: Float,
) {
    private val start = replyTravel(abs(initial), threshold) * if (initial < 0f) -1f else 1f
    private var raw = start
    private var previous = 0f
    private var velocity = 0f
    private var moved = 0L
    var distance = initial
        private set
    var dragging = false
        private set
    var vertical = false
        private set

    fun move(dx: Float, dy: Float, time: Long): Boolean {
        if (vertical) return false
        if (!dragging) {
            if (maxOf(abs(dx), abs(dy)) < slop) return false
            if (abs(dy) >= abs(dx)) {
                vertical = true
                return false
            }
            dragging = true
            previous = if (dx < 0f) -slop else slop
        }
        val delta = dx - previous
        if (delta != 0f) {
            val interval = time - moved
            velocity = if (moved > 0 && interval in 1..50) delta * 1000 / interval else 0f
            moved = time
            previous = dx
            raw = (raw + delta).coerceIn(-threshold * 2.5f, threshold * 2.5f)
            distance = replyDistance(abs(raw), threshold) * if (raw < 0f) -1f else 1f
        }
        return true
    }

    fun commits(time: Long): Boolean {
        val speed = if (time - moved in 0..50) velocity else 0f
        return dragging && commitsReply(start, raw, speed, threshold, density)
    }
}

@Composable
private fun SwipeToReply(
    post: Obj,
    enabled: Boolean,
    preview: ReplyPull?,
    motion: Boolean,
    onReply: () -> Unit,
    content: @Composable () -> Unit,
) {
    val id = post.id
    val haptic = LocalHapticFeedback.current
    val threshold = with(LocalDensity.current) { 46.dp.toPx() }
    val scope = rememberCoroutineScope()
    val direction = if (LocalLayoutDirection.current == LayoutDirection.Ltr) 1f else -1f
    val reply by rememberUpdatedState(onReply)
    val currentPreview by rememberUpdatedState(preview)
    val currentPost by rememberUpdatedState(post)
    var distance by remember(id) { mutableFloatStateOf(0f) }
    val backward by remember(id) { derivedStateOf { distance < 0f } }
    Box(
        Modifier.pointerInput(id, enabled, threshold, direction, motion) {
            if (!enabled) {
                distance = 0f
                return@pointerInput
            }
            var settle: Job? = null
            var pull: ReplyPull? = null
            fun release(accepted: Boolean) {
                if (accepted) reply()
                if (!motion || distance == 0f) {
                    distance = 0f
                    pull?.settle(id, 0f)
                    return
                }
                val sign = if (distance < 0f) -1f else 1f
                settle = scope.launch {
                    animate(
                        initialValue = abs(distance),
                        targetValue = 0f,
                        animationSpec = tween(212, easing = chatEase),
                    ) { value, _ ->
                        distance = sign * value.coerceAtLeast(0f)
                        if (!accepted) pull?.settle(id, abs(distance) / threshold)
                    }
                    pull?.settle(id, 0f)
                }
            }
            try {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    settle?.cancel()
                    val drag = ReplyDrag(distance, threshold, viewConfiguration.touchSlop, density)
                    var candidate: Reply? = null
                    var accepted = false
                    while (true) {
                        // Child controls, including scrubbing, get first refusal.
                        // A second finger or a consumed gesture always cancels.
                        val change = awaitPointerEvent().changes.singleOrNull() ?: break
                        if (change.id != down.id || change.isConsumed) break
                        if (change.changedToUp()) {
                            if (drag.dragging) {
                                change.consume()
                                accepted = drag.commits(change.uptimeMillis)
                            }
                            break
                        }
                        val delta = change.position - down.position
                        val started = drag.dragging
                        if (!drag.move(delta.x * direction, delta.y, change.uptimeMillis)) {
                            if (drag.vertical) break
                            if (awaitPointerEvent(PointerEventPass.Final).changes.any { it.isConsumed }) break
                            continue
                        }
                        change.consume()
                        if (!started) {
                            pull = currentPreview
                            candidate = pull?.let { currentPost.asReply() }
                        }
                        if (abs(distance) < threshold && abs(drag.distance) >= threshold)
                            haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                        distance = drag.distance
                        candidate?.let { pull?.drag(it, abs(distance) / threshold) }
                    }
                    if (drag.dragging || distance != 0f) release(accepted)
                }
            } finally {
                settle?.cancel()
                pull?.settle(id, 0f)
                distance = 0f
            }
        }
    ) {
        Icon(
            painterResource(R.drawable.message_reply),
            null,
            tint = Coal,
            modifier =
                Modifier.align(if (backward) Alignment.CenterEnd else Alignment.CenterStart)
                    .size(36.dp)
                    .graphicsLayer {
                        val amount = (abs(distance) / threshold).coerceIn(0f, 1f)
                        alpha = amount
                        if (motion) {
                            scaleX = .75f + .25f * amount
                            scaleY = scaleX
                        }
                    }
                    .background(Sky, CircleShape)
                    .padding(CoronaStyle.compact),
        )
        Box(
            Modifier.graphicsLayer {
                translationX = distance * direction
                if (motion) {
                    transformOrigin = TransformOrigin(if (direction > 0) .2f else .8f, .5f)
                    rotationZ = replyRotation(translationX, threshold)
                }
            }
        ) { content() }
    }
}

internal fun replyRotation(offset: Float, threshold: Float) = (offset / threshold).coerceIn(-1f, 1f) * 3f

private val ReceivedSurface = Color(0xFF171D27)
private val SentShape = RoundedCornerShape(23.dp, 23.dp, 7.dp, 23.dp)
private val ReceivedShape = RoundedCornerShape(23.dp, 23.dp, 23.dp, 7.dp)
private val PictureShape = RoundedCornerShape(24.dp)

internal fun ownPost(account: Long, author: Long, source: String) =
    account > 0L && author == account && source.isEmpty()

internal fun showAuthor(mine: Boolean, direct: Boolean, continued: Boolean) =
    !mine && !direct && !continued

@Composable
private fun PendingBubble(
    send: PendingMessage,
    width: Dp,
    motion: Boolean,
    compact: Boolean,
    continued: Boolean,
    direct: Boolean,
) {
    val progress = remember(send) {
        Animatable(if (motion) sendProgress(send.departure, SystemClock.uptimeMillis()) else 1f)
    }
    LaunchedEffect(send, motion) {
        if (motion && progress.value < 1f)
            progress.animateTo(1f, tween((SendMillis * (1f - progress.value)).toInt(), easing = LinearEasing))
        else progress.snapTo(1f)
    }
    Box(
        Modifier.fillMaxWidth().padding(top = if (continued) 0.dp else CoronaStyle.compact),
        contentAlignment = Alignment.CenterEnd,
    ) {
        Column(
            Modifier.widthIn(min = CoronaStyle.minimumTarget, max = width)
                .heightIn(min = CoronaStyle.minimumTarget)
                .sendEntrance(progress, LocalLayoutDirection.current)
                .background(SentSurface, SentShape)
                .semantics(mergeDescendants = true) { stateDescription = localCopy("Sending…") }
                .drawBehind {
                    // The clock fits in the normal text inset. Removing it
                    // on confirmation leaves the message at the same width.
                    val x = if (layoutDirection == LayoutDirection.Ltr) size.width - 9.dp.toPx() else 9.dp.toPx()
                    val at = Offset(x, size.height - 12.dp.toPx())
                    val ink = SentInk.copy(alpha = .62f)
                    val stroke = 1.1.dp.toPx()
                    drawCircle(ink, 4.5.dp.toPx(), at, style = Stroke(stroke))
                    drawLine(ink, at, at - Offset(0f, 2.8.dp.toPx()), stroke)
                    drawLine(ink, at, at + Offset(2.dp.toPx(), 1.dp.toPx()), stroke)
                }
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
        ) {
            send.quote?.let { MessageQuote(it.author, it.text, SentInk, direct) }
            Text(
                send.message.text,
                maxLines = if (compact) 2 else 4,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
                color = SentInk,
            )
        }
    }
}

private class ChatAttachments(hub: Hub) {
    val files = hub.files.associateBy { it.id }
    val events = hub.events.associateBy { it.id }
}

@Composable
private fun Post(
    hub: Hub,
    post: Obj,
    highlighted: Boolean,
    continued: Boolean,
    textWidth: Dp,
    mediaWidth: Dp,
    attachments: ChatAttachments,
    recordings: VoiceNotes,
    preview: ReplyPull?,
    motion: Boolean,
    modifier: Modifier,
) {
    val mine = ownPost(hub.me.id, post.optLong("user"), post.text("source"))
    val direct = hub.direct
    val sender = showAuthor(mine, direct, continued)
    val color by
        androidx.compose.animation.animateColorAsState(
            if (!highlighted) Color.Transparent
            else if (mine) SentInk.copy(alpha = .12f) else Sky.copy(alpha = .16f),
            animationSpec = if (motion) tween(CoronaStyle.response, easing = chatEase) else snap(),
            label = "Message location",
        )
    val author = post.name
    val created = post.optLong("created")
    val time = remember(created) { date(created, "HH:mm") }
    val file = attachments.files[post.optLong("file")]
    val recording = file?.takeIf { audioAttachment(it.text("mime"), it.name) }
    val video = file?.takeIf { videoAttachment(it.text("mime"), it.name) }
    val recordingStyle = recording?.let { recordingStyle(it.optBoolean("voice")) }
    val event = attachments.events[post.optLong("event")]
    val picture = file?.picture == true && file.optLong("size") <= maxPhotoBytes
    val photos = LocalPhotos.current
    val focus = LocalFocusManager.current
    val anchor = if (picture) remember(file.id) { PhotoAnchor() } else null
    val anchorMenu = LocalMessageAnchor.current
    val location = if (file == null && event == null) remember(post.id) { BubbleLocation() } else null
    val actions = {
        if (hub.chatActive) {
            hub.currentMessage(post)?.let {
                anchorMenu.select(it, location)
                hub.panel("post", it)
            }
        }
    }
    val reply = { hub.currentMessage(post)?.let(hub::replyTo) }
    val editable = hub.history.draft.edit == null
    val canReply = hub.chatActive && !hub.paused && editable
    val quickHeart: (() -> Unit)? =
        if (file != null || event != null || !canReply) null
        else ({ hub.toggleReaction(post, ReactionSymbol.Heart.wire) })
    val primary =
        when {
            recording != null && !recordings.audio.playbackAllowed -> localCopy("Voice message options")
            recording != null -> recordings.audio.current?.takeIf { it.id == recording.id }.playLabel()
            picture -> localCopy("View photo")
            file != null -> localCopy("File")
            event != null -> localCopy("Event")
            else -> localCopy("Message actions")
        }
    val shape =
        when {
            picture -> PictureShape
            recordingStyle != null -> recordingStyle.shape
            event != null || file != null -> RoundedCornerShape(CoronaStyle.radiusLarge)
            mine -> SentShape
            else -> ReceivedShape
        }
    val surface =
        when {
            picture -> Color.Transparent
            recordingStyle != null -> recordingStyle.surface
            event != null || file != null -> ReceivedSurface
            mine -> SentSurface
            else -> ReceivedSurface
        }
    Column(
        Modifier.fillMaxWidth().padding(top = if (continued) 0.dp else CoronaStyle.compact),
        horizontalAlignment = if (mine) Alignment.End else Alignment.Start,
    ) {
        if (sender)
            Text(
                author,
                modifier =
                    Modifier.padding(start = CoronaStyle.gap, bottom = 4.dp)
                        .clearAndSetSemantics {},
                color = Sky,
                style = MaterialTheme.typography.labelLarge,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        if (post.optLong("file") > 0 && post.text("replyName").isNotEmpty()) {
            Box(Modifier.widthIn(max = mediaWidth).background(ColorSheet, RoundedCornerShape(15.dp)).padding(horizontal = 8.dp)) {
                MessageQuote(post.text("replyName"), post.text("replyText"), Sky, direct) {
                    hub.history.target = MessageTarget(post.optLong("reply"), MessageSource.Quote)
                }
            }
        }
        SwipeToReply(post, canReply, preview, motion, { reply() }) {
            val width = when {
                recordingStyle == RecordingStyle.Voice -> minOf(RecordingWidth, mediaWidth)
                event != null || file != null -> mediaWidth
                else -> textWidth
            }
            // The video frame owns its gestures and decoder. A generic file
            // click here would stop it and open another player at zero.
            val tap =
                if (video != null) Modifier
                else
                    Modifier.combinedClickable(
                        onClickLabel = primary,
                        role = Role.Button,
                        onLongClickLabel = localCopy("Message actions"),
                        onLongClick = actions,
                        onDoubleClick = quickHeart,
                        onClick = {
                            if (hub.chatActive)
                                when {
                                    recording != null && !recordings.audio.playbackAllowed -> actions()
                                    recording != null -> recordings.audio.toggle(recording)
                                    file != null -> {
                                        focus.clearFocus()
                                        photos.source = anchor
                                        hub.panel("file", file)
                                    }
                                    event != null -> hub.panel("event", event)
                                    else -> actions()
                                }
                        },
                    )
            val bubble =
                modifier
                    .widthIn(min = CoronaStyle.minimumTarget, max = width)
                    .heightIn(min = CoronaStyle.minimumTarget)
                    .clip(shape)
                    .background(surface)
                    .drawBehind { drawRect(color) }
                    .then(tap)
                    .semantics {
                        text = AnnotatedString("$author · $time")
                        if (recording != null) {
                            val label = if (recordingStyle == RecordingStyle.Voice) localCopy("Voice message") else recording.name
                            contentDescription = primary + " · " + label
                        }
                        if (post.optLong("edited") > 0) stateDescription = localCopy("Edited")
                        if (hub.chatActive) {
                            val rights = hub.rights(post)
                            customActions =
                                buildList {
                                    if (recording != null)
                                        add(CustomAccessibilityAction(localCopy("Voice message options")) {
                                            actions()
                                            true
                                        })
                                    if (canReply)
                                        add(CustomAccessibilityAction(localCopy("Reply")) {
                                            reply()
                                            true
                                        })
                                    if (rights.edit && editable)
                                        add(CustomAccessibilityAction(localCopy("Edit message")) {
                                            hub.beginEdit(post)
                                            true
                                        })
                                    if (rights.remove)
                                        add(CustomAccessibilityAction(localCopy("Remove message")) {
                                            hub.panel("deletePost", post)
                                            true
                                        })
                                }
                        }
                    }
            when {
                picture ->
                    Thumb(
                        hub,
                        file,
                        bubble.fillMaxWidth().aspectRatio(1.48f),
                        anchor = anchor,
                    )
                event != null -> ChatEvent(event, bubble)
                recording != null ->
                    VoiceNote(hub, recording, post.id, recordings, bubble, motion, actions)
                video != null -> InlineVideo(hub, bubble, file = video, post = post.id, actions = actions)
                file != null -> ChatFile(file, bubble)
                else -> TextBubble(hub, post, mine, direct, bubble.onPlaced { location?.coordinates = it })
            }
        }
        Reactions(hub, post, motion)
    }
}

@Composable
private fun TextBubble(hub: Hub, post: Obj, mine: Boolean, direct: Boolean, modifier: Modifier) {
    val ink = if (mine) SentInk else Snow
    val body = post.text("text").ifBlank {
        when {
            post.optLong("file") != 0L -> localCopy("File no longer available")
            post.optLong("event") != 0L -> localCopy("Event no longer available")
            else -> localCopy("Attachment")
        }
    }
    Column(
        modifier.padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
    ) {
        val quoted = post.text("replyName")
        if (quoted.isNotEmpty())
            MessageQuote(quoted, post.text("replyText"), if (mine) SentInk else Sky, direct) {
                hub.history.target = MessageTarget(post.optLong("reply"), MessageSource.Quote)
            }
        Text(body, style = MaterialTheme.typography.bodyLarge, color = ink)
    }
}

@Composable
private fun MessageQuote(author: String, text: String, tint: Color, direct: Boolean, open: (() -> Unit)? = null) {
    val excerpt = text.ifBlank { localCopy("Attachment") }
    val tap = if (open == null) Modifier
        else Modifier.clickable(onClickLabel = localCopy("Show original message"), onClick = open)
    Row(
        Modifier.clip(RoundedCornerShape(CoronaStyle.radiusSmall))
            .background(tint.copy(alpha = .08f))
            .then(tap)
            .heightIn(min = CoronaStyle.minimumTarget)
            .padding(horizontal = CoronaStyle.compact, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        Icon(painterResource(R.drawable.message_reply), null, Modifier.size(16.dp), tint)
        Text(
            if (direct) excerpt else "$author · $excerpt",
            style = MaterialTheme.typography.bodyMedium,
            color = tint,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ChatEvent(event: Obj, modifier: Modifier) {
    val start = event.start
    val day = remember(start) { date(start, "d MMM") }
    val time = remember(start) { date(start, "HH:mm") }
    Row(
        modifier.fillMaxWidth().padding(horizontal = CoronaStyle.gap, vertical = CoronaStyle.compact),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(day, color = Rose, style = MaterialTheme.typography.labelLarge)
        Text(
            event.title,
            modifier = Modifier.weight(1f),
            color = Snow,
            style = MaterialTheme.typography.titleSmall,
            maxLines = if (LocalDensity.current.fontScale > 1.3f) 2 else 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(time, color = Quiet, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
private fun ChatFile(file: Obj, modifier: Modifier) {
    Row(
        modifier.padding(horizontal = CoronaStyle.gap, vertical = CoronaStyle.compact),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FileSymbol(false)
        Text(
            file.name,
            modifier = Modifier.weight(1f, fill = false),
            color = Snow,
            maxLines = 2,
            overflow = TextOverflow.MiddleEllipsis,
        )
    }
}

internal data class ReactionMark(val count: Int, val mine: Boolean)

internal class ReactionChanges {
    private var previous: Map<String, ReactionMark>? = null

    fun changed(next: Map<String, ReactionMark>): String? {
        val before = previous ?: return null
        return next.entries.firstOrNull { (emoji, mark) -> before[emoji] != mark }?.key
    }

    fun record(next: Map<String, ReactionMark>) {
        previous = next
    }

    fun effect(next: Map<String, ReactionMark>): Pair<String, ReactionEffect>? {
        val emoji = changed(next) ?: return null
        return emoji to reactionEffect(previous?.get(emoji), next.getValue(emoji))
    }
}

internal enum class ReactionEffect { Add, Remove, More, Fewer }

internal fun reactionEffect(before: ReactionMark?, after: ReactionMark): ReactionEffect = when {
    after.mine && before?.mine != true -> ReactionEffect.Add
    !after.mine && before?.mine == true -> ReactionEffect.Remove
    after.count > (before?.count ?: 0) -> ReactionEffect.More
    else -> ReactionEffect.Fewer
}

@Composable
private fun Reactions(hub: Hub, post: Obj, motion: Boolean) {
    val reactions = hub.reactionMarks(post)
    val changes = remember(post.id, hub.me.id) { ReactionChanges() }
    val changed = remember(changes, reactions, motion) {
        if (motion) changes.effect(reactions) else null
    }
    if (!hub.foreground || hub.screen != "post" || hub.selected.id != post.id)
        SideEffect(changes, reactions) { changes.record(reactions) }
    if (reactions.isEmpty()) return
    val ordered = remember(reactions) {
        reactions.entries.sortedBy { ReactionSymbol.forWire(it.key)?.ordinal ?: Int.MAX_VALUE }
    }
    FlowRow {
        for ((emoji, mark) in ordered) key(emoji) {
            val effect = changed?.takeIf { it.first == emoji }?.second
            ReactionButton(hub, post, emoji, mark, effect = effect)
        }
    }
}
