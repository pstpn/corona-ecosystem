package org.pstpn.corona

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.roundToInt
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
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val threshold = with(LocalDensity.current) { 54.dp.roundToPx() }
    val newest = history.messages.lastOrNull()?.id
    var following by remember { mutableStateOf(true) }
    var unread by remember { mutableStateOf(false) }
    var highlighted by remember { mutableLongStateOf(0L) }
    val atEnd by
        remember(list) {
            derivedStateOf {
                list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset <= 4
            }
        }

    // Only the reader can leave follow mode. New rows and keyboard resizes
    // also change visible indices, without indicating a scroll gesture.
    LaunchedEffect(list, threshold) {
        snapshotFlow {
            list.isScrollInProgress to
                (list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > threshold)
        }
            .collect { (moving, away) ->
                if (moving && away && history.target == null) following = false
            }
    }

    LaunchedEffect(newest) {
        if (newest == null || history.inArchive || history.target != null) return@LaunchedEffect
        if (following) list.scrollToItem(0) else unread = true
    }

    LaunchedEffect(history.target) {
        val target = history.target ?: return@LaunchedEffect
        try {
            val index = history.reveal(hub.client, hub.channel, target)
            if (index >= 0 && history.target == target) {
                following = index == 0 && !history.inArchive
                list.scrollToItem(index)
                highlighted = target.id
            }
        } catch (e: Exception) {
            hub.issue(e)
        } finally {
            if (history.target == target) history.target = null
        }
    }
    LaunchedEffect(highlighted) {
        if (highlighted != 0L) {
            delay(1150)
            highlighted = 0L
        }
    }

    LaunchedEffect(list, newest) {
        if (newest == null) return@LaunchedEffect
        snapshotFlow {
            atEnd &&
                !history.inArchive &&
                history.target == null &&
                hub.tab == Destination.Chat &&
                hub.screen.isEmpty() &&
                !hub.searching &&
                hub.online &&
                list.layoutInfo.visibleItemsInfo.any { it.key == newest }
        }
            .collect { visible ->
                if (visible) {
                    following = true
                    unread = false
                    runCatching { hub.readThrough(newest) }
                }
            }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val compact = maxHeight < 320.dp
        val messages = history.messages.asReversed()
        Column(Modifier.fillMaxSize()) {
            LazyColumn(
                state = list,
                reverseLayout = true,
                modifier = Modifier.weight(1f).fillMaxWidth().clipToBounds(),
                contentPadding =
                    PaddingValues(
                        horizontal = if (compact) CoronaStyle.gap else CoronaStyle.inset,
                        vertical = if (compact) CoronaStyle.compact else CoronaStyle.gap,
                    ),
                verticalArrangement =
                    Arrangement.spacedBy(if (compact) CoronaStyle.compact else CoronaStyle.gap),
            ) {
                itemsIndexed(messages, key = { _, message -> message.id }) { index, message ->
                    // Keep the date and post under one key so search and quotes
                    // can keep using the message index from ChatHistory.
                    MessageDay(message, messages.getOrNull(index + 1))
                    Post(hub, message, highlighted == message.id)
                }
                if (messages.isEmpty() && !hub.paused) {
                    item {
                        Text(
                            localCopy("Start the conversation"),
                            color = Quiet,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                if (history.hasEarlier) {
                    item {
                        TextButton(onClick = { hub.run { hub.refresh(HistoryUpdate.Older) } }) {
                            Text(localCopy("Earlier messages"))
                        }
                    }
                }
            }
            if (!following || history.inArchive) {
                FilledTonalButton(
                    onClick = {
                        scope.launch {
                            try {
                                if (history.inArchive) hub.refresh(HistoryUpdate.Latest)
                                list.scrollToItem(0)
                                following = true
                                unread = false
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
                        if (unread || history.newWhileReading) localCopy("New messages")
                        else localCopy("Jump to latest"),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            MessageComposer(hub, compact) {
                following = true
                scope.launch { list.scrollToItem(0) }
            }
        }
    }
}

@Composable
private fun MessageDay(post: Obj, older: Obj?) {
    val created = post.optLong("created")
    val previous = older?.optLong("created")
    val label =
        remember(created, previous) {
            val zone = ZoneId.systemDefault()
            val day = Instant.ofEpochMilli(created).atZone(zone).toLocalDate()
            if (previous != null && Instant.ofEpochMilli(previous).atZone(zone).toLocalDate() == day)
                null
            else day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
        } ?: return
    Row(
        Modifier.fillMaxWidth().padding(vertical = CoronaStyle.gap),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
    ) {
        HorizontalDivider(Modifier.weight(1f))
        Text(label, color = Quiet, style = MaterialTheme.typography.labelMedium)
        HorizontalDivider(Modifier.weight(1f))
    }
}

// Horizontal touch slop is handled by Compose so vertical gestures can still
// scroll the list. Only a deliberate swipe towards the end starts a reply.
@Composable
private fun SwipeToReply(
    id: Long,
    enabled: Boolean,
    onReply: () -> Unit,
    content: @Composable () -> Unit,
) {
    val haptic = LocalHapticFeedback.current
    val threshold = with(LocalDensity.current) { 56.dp.toPx() }
    val direction = if (LocalLayoutDirection.current == LayoutDirection.Ltr) 1f else -1f
    val reply by rememberUpdatedState(onReply)
    var distance by remember(id) { mutableFloatStateOf(0f) }
    val offset by
        animateFloatAsState(
            targetValue = distance,
            animationSpec = if (distance > 0) snap() else spring(dampingRatio = .87f),
            label = "Swipe to reply",
        )
    Box(
        Modifier.fillMaxWidth().pointerInput(id, enabled, threshold, direction) {
            if (!enabled) return@pointerInput
            detectHorizontalDragGestures(
                onDragCancel = { distance = 0f },
                onDragEnd = {
                    if (distance >= threshold) reply()
                    distance = 0f
                },
            ) { _, delta ->
                val next = (distance + delta * direction).coerceIn(0f, threshold * 1.28f)
                if (distance < threshold && next >= threshold) {
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                }
                distance = next
            }
        }
    ) {
        if (offset > 0f) {
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowLeft,
                null,
                tint = Sky.copy(alpha = (offset / threshold).coerceIn(0f, 1f)),
                modifier = Modifier.align(Alignment.CenterStart),
            )
        }
        Box(Modifier.offset { IntOffset(offset.roundToInt(), 0) }) { content() }
    }
}

@Composable
private fun Post(hub: Hub, post: Obj, highlighted: Boolean) {
    val color by
        androidx.compose.animation.animateColorAsState(
            if (highlighted) Sky.copy(alpha = .14f) else Color.Transparent,
            animationSpec = tween(CoronaStyle.response),
            label = "Message location",
        )
    val description = localCopy("Reply")
    val reply = { hub.replyTo(post) }
    SwipeToReply(post.id, !hub.paused, reply) {
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = CoronaStyle.minimumTarget)
                .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
                .background(color)
                .clickable { hub.panel("post", post) }
                .semantics {
                    if (!hub.paused)
                        customActions =
                            listOf(
                                CustomAccessibilityAction(description) {
                                    reply()
                                    true
                                }
                            )
                },
            horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        ) {
            Face(post.name, post.optLong("user"))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
                    Text(
                        post.name,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        date(post.optLong("created"), "HH:mm"),
                        color = Quiet,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    if (post.optLong("edited") > 0) {
                        Text(
                            localCopy("Edited"),
                            color = Quiet,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
                if (post.text("replyName").isNotEmpty()) {
                    val excerpt = post.text("replyText").ifBlank { localCopy("Attachment") }
                    Row(
                        Modifier.fillMaxWidth()
                            .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
                            .background(Sky.copy(.08f))
                            .clickable(onClickLabel = localCopy("Show original message")) {
                                hub.history.target =
                                    MessageTarget(post.optLong("reply"), MessageSource.Quote)
                            }
                            .heightIn(min = CoronaStyle.minimumTarget)
                            .padding(horizontal = CoronaStyle.compact, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, null, tint = Sky)
                        Text(
                            post.text("replyName") + " · " + excerpt,
                            style = MaterialTheme.typography.bodyMedium,
                            color = Sky,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (post.text("text").isNotEmpty()) {
                    Text(post.text("text"), style = MaterialTheme.typography.bodyLarge)
                }
                Attachments(hub, post)
                Reactions(hub, post)
            }
        }
    }
}

@Composable
private fun Attachments(hub: Hub, post: Obj) {
    if (post.optLong("file") != 0L) {
        hub.files
            .find { it.id == post.optLong("file") }
            ?.let { file ->
                if (file.picture) {
                    Thumb(
                        hub,
                        file,
                        Modifier.widthIn(max = 440.dp).fillMaxWidth().aspectRatio(1.77f)
                            .clickable(onClickLabel = localCopy("View photo")) {
                                hub.panel("file", file)
                            },
                    )
                } else FileRow(hub, file)
            }
    }
    if (post.optLong("event") != 0L) {
        hub.events.find { it.id == post.optLong("event") }?.let { EventRow(hub, it) }
    }
}

@Composable
private fun Reactions(hub: Hub, post: Obj) {
    val reactions = remember(post) { post.list("reactions").groupBy { it.text("emoji") } }
    if (reactions.isEmpty()) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
        reactions.forEach { (emoji, accounts) ->
            val reacted = accounts.any { it.optLong("user") == hub.me.id }
            val count = if (accounts.size > 1) " " + accounts.size else ""
            Box(
                Modifier.sizeIn(minWidth = CoronaStyle.minimumTarget, minHeight = CoronaStyle.minimumTarget)
                    .semantics { selected = reacted }
                    .clickable(enabled = !hub.paused) { hub.run { hub.react(post, emoji) } },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    emoji + count,
                    modifier =
                        Modifier.background(if (reacted) Sky.copy(.18f) else Panel, CircleShape)
                            .padding(horizontal = CoronaStyle.gap, vertical = 5.dp),
                    color = if (reacted) Sky else Quiet,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}
