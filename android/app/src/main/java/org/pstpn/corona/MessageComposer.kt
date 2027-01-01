package org.pstpn.corona

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.key.*
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

internal val InputSurface = Color(0xFF1B222E)
internal val SentSurface = Color(0xFFADDCF3)
internal val SentInk = Color(0xFF0B2233)

// Changing the action under a finger must not turn a second tap on Send
// into a microphone start, or a second tap on Stop into an upload.
internal class ComposerGuard {
    var pending by mutableStateOf<Any?>(null)
        private set
    val blocked get() = pending != null

    fun block() {
        pending = Any()
    }

    fun release(token: Any) {
        if (pending === token) pending = null
    }
}

@Composable
internal fun MessageComposer(
    hub: Hub,
    compact: Boolean,
    inlineReply: Boolean,
    pull: ReplyPull,
    motion: Boolean,
    followLatest: () -> Unit,
) {
    if (hub.paused) {
        TextButton(onClick = { hub.panel("members") }) {
            Text(localCopy("Conversation paused"), color = Quiet)
        }
        return
    }

    val draft = hub.history.draft
    val guard = remember(draft) { ComposerGuard() }
    val interval = LocalViewConfiguration.current.doubleTapTimeoutMillis
    guard.pending?.let { token ->
        LaunchedEffect(token, interval) {
            delay(interval)
            guard.release(token)
        }
    }
    val recording = hub.attachment?.takeIf { it.voice && hub.matchesAttachment(it) }
    if (recording != null) {
        key(recording) {
            Box(Modifier.fillMaxWidth().padding(horizontal = CoronaStyle.gap, vertical = 6.dp)) {
                AttachmentEditor(hub, recording, guard)
            }
        }
        return
    }
    val enabled = hub.room != null && hub.tab == Destination.Chat
    val destination = hub.channel
    val canPost = hub.canCompose(draft, destination)
    val edit = draft.edit
    val editing = edit != null
    val initialEdit = remember(draft) { edit }
    val bounce = remember(edit) {
        if (editing && edit !== initialEdit && motion) Animatable(0f) else null
    }
    if (bounce != null) LaunchedEffect(bounce, motion) {
        if (motion) bounce.animateTo(1f, tween(EditMillis, easing = easeOut)) else bounce.snapTo(1f)
    }
    val attachmentAnchor = LocalAttachmentAnchor.current
    val target = if (canPost && !editing) hub.uploadDestination else null
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val prompt = localCopy(if (editing) "Edit message" else "Message")
    val shape = RoundedCornerShape(24.dp)
    var focused by remember { mutableStateOf(false) }
    val keyboardFocus = focused && LocalInputModeManager.current.inputMode == InputMode.Keyboard
    val lines =
        when {
            compact -> 1
            LocalDensity.current.fontScale > 1.3f -> 2
            else -> 4
        }
    if (draft.focusReply && enabled && hub.chatActive) {
        SideEffect {
            draft.focusReply = false
            focus.requestFocus()
            keyboard?.show()
        }
    }

    val value = edit?.text ?: draft.text
    var field by remember(draft, edit) {
        mutableStateOf(TextFieldValue(value, TextRange(value.length)))
    }
    val reply =
        if (edit == null) draft.reply
        else Reply(edit.id, localCopy("Edit message"), "")
    val cancel: () -> Unit = {
        if (edit == null) draft.reply = null
        else if (!edit.saving) draft.finishEdit(edit)
        focus.requestFocus()
    }
    BackHandler(enabled = editing && hub.chatActive && !edit.saving) {
        edit?.let(draft::finishEdit)
    }
    Column(
        Modifier.fillMaxWidth()
            .padding(
                horizontal = if (compact) CoronaStyle.gap else 16.dp,
                vertical = if (compact) 4.dp else CoronaStyle.compact,
            )
    ) {
        val failure = draft.failure
        if (edit == null && failure != null) {
            FailedMessage(draft, failure, canPost && !draft.sending) {
                hub.sendMessage(draft, destination, followLatest, failure)
            }
        }
        val warning = edit?.error
        if (draft.tooLong || warning != null) {
            Text(
                localCopy(
                    if (draft.tooLong) "Write a message up to 8,000 characters."
                    else warning.orEmpty()
                ),
                Modifier.padding(bottom = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
                color = Rose,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
            verticalAlignment = Alignment.Bottom,
        ) {
            Column(
                Modifier.weight(1f)
                    .editBounce(bounce)
                    .background(InputSurface, shape)
                    .then(if (keyboardFocus) Modifier.border(1.dp, Quiet, shape) else Modifier)
                    .padding(end = CoronaStyle.compact)
            ) {
                if (!inlineReply) QuoteEdge(reply, pull, motion, compact, false, edit, cancel)
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (!editing)
                        IconButton(
                            onClick = { target?.let(hub::chooseAttachment) },
                            enabled = target != null,
                            modifier = Modifier.size(CoronaStyle.minimumTarget)
                                .onGloballyPositioned { attachmentAnchor.bounds = it.boundsInWindow() }
                                .pressRays(Sky, target != null),
                            colors = IconButtonDefaults.iconButtonColors(contentColor = Quiet),
                        ) {
                            Icon(
                                Icons.Outlined.Add,
                                localCopy("Attach file"),
                                Modifier.size(24.dp),
                            )
                        }
                    if (inlineReply) QuoteEdge(reply, pull, motion, true, true, edit, cancel)
                    BasicTextField(
                        value =
                            if (field.text == value) field
                            else TextFieldValue(value, TextRange(value.length)),
                        onValueChange = {
                            if (draft.edit === edit && edit?.saving != true) {
                                field = it
                                if (edit != null) edit.text = it.text else draft.text = it.text
                            }
                        },
                        enabled = enabled,
                        readOnly = edit?.saving == true,
                        modifier =
                            Modifier.weight(1f)
                                .padding(start = if (editing && !inlineReply) CoronaStyle.gap else 0.dp)
                                .focusRequester(focus)
                                .onFocusChanged { focused = it.isFocused }
                                .onPreviewKeyEvent {
                                    if (reply != null && it.type == KeyEventType.KeyDown &&
                                        it.key == Key.Escape && edit?.saving != true
                                    ) {
                                        cancel()
                                        true
                                    } else false
                                }
                                .semantics { contentDescription = prompt },
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = Snow),
                        maxLines = lines,
                        cursorBrush = SolidColor(Sky),
                        decorationBox = { input ->
                            Box(
                                Modifier.fillMaxWidth()
                                    .heightIn(min = CoronaStyle.minimumTarget)
                                    .padding(vertical = CoronaStyle.compact),
                                contentAlignment = Alignment.CenterStart,
                            ) {
                                if (value.isEmpty())
                                    Text(
                                        prompt,
                                        Modifier.clearAndSetSemantics {},
                                        color = Quiet,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                input()
                            }
                        },
                    )
                }
            }
            // Only the glyph changes. The field and cursor keep their width.
            val voice = edit == null && draft.text.isBlank()
            val active =
                if (voice) target != null && hub.callTarget == null && draft.canRecord && !guard.blocked
                else canPost && (edit?.canSave ?: draft.canSend)
            val retry = edit?.error == "Save failed"
            val label = when {
                voice -> "Record voice message"
                retry -> "Retry"
                editing -> "Save"
                else -> "Send message"
            }
            key(label, active) {
                ComposerButton(label, active, onClick = {
                    if (voice) {
                        if (!guard.blocked) target?.let(hub::recordVoice)
                    } else {
                        guard.block()
                        if (edit != null) hub.saveEdit(draft, destination, edit)
                        else hub.sendMessage(draft, destination, followLatest)
                    }
                }) { tint ->
                    when {
                        voice -> VoiceMicrophone(tint)
                        retry -> Icon(Icons.Outlined.Refresh, null, tint = tint)
                        editing -> Icon(Icons.Outlined.Check, null, tint = tint)
                        else -> Icon(Icons.AutoMirrored.Outlined.Send, null, Modifier.size(21.dp), tint)
                    }
                }
            }
        }
    }
}

// During a swipe the quote floats above the field and reserves no height.
// On release its lower edge stays attached while the list makes room.
@Composable
private fun QuoteEdge(
    reply: Reply?,
    pull: ReplyPull,
    motion: Boolean,
    compact: Boolean,
    inline: Boolean,
    edit: MessageEdit?,
    cancel: () -> Unit,
) {
    val dragging = if (reply == null && motion && !inline) pull.quote else null
    var previous by remember { mutableStateOf(reply) }
    var previousEdit by remember { mutableStateOf(edit != null) }
    val start =
        remember(pull, reply?.id) {
            if (reply != null && pull.quote?.id == reply.id) pull.fraction else 0f
        }
    val open by
        animateFloatAsState(
            targetValue = if (reply != null) 1f else 0f,
            animationSpec =
                if (!motion) snap()
                else tween(
                    if (reply == null) CoronaStyle.response else CoronaStyle.transition,
                    easing = chatEase,
                ),
            label = "Reply edge",
            finishedListener = { if (it == 0f) previous = null },
        )
    if (reply != null)
        SideEffect(reply, edit) {
            previous = reply
            previousEdit = edit != null
            pull.settle(reply.id, 0f)
        }
    val shown = reply ?: dragging ?: previous ?: return
    val edge =
        Modifier.layout { measurable, constraints ->
                val panel = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
                val height = if (inline) panel.height else (panel.height * open).roundToInt()
                val width = if (inline) (panel.width * open).roundToInt() else panel.width
                layout(width, height) {
                    panel.placeRelative(0, height - panel.height)
                }
            }
            .fillMaxWidth(if (inline) .32f else 1f)
            .drawWithContent {
                val amount = if (dragging != null) pull.fraction else start + (1f - start) * open
                val width = size.width * amount
                val left = if (layoutDirection == LayoutDirection.Ltr) 0f else size.width - width
                clipRect(left = left, right = left + width) { this@drawWithContent.drawContent() }
            }
            .then(if (reply == null) Modifier.clearAndSetSemantics {} else Modifier)
            .background(InputSurface, RoundedCornerShape(CoronaStyle.radiusLarge))
            .padding(start = if (inline) 0.dp else CoronaStyle.gap)
    ReplyPreview(
        shown,
        edge,
        cancel,
        compact,
        enabled = reply != null && edit?.saving != true,
        editing = if (reply == null && dragging == null) previousEdit else edit != null,
    )
}

@Composable
private fun ReplyPreview(
    reply: Reply,
    modifier: Modifier,
    cancel: () -> Unit,
    compact: Boolean,
    enabled: Boolean,
    editing: Boolean,
) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        if (editing && !compact) {
            Icon(painterResource(R.drawable.message_edit), null, Modifier.size(18.dp), tint = Quiet)
            Spacer(Modifier.width(CoronaStyle.compact))
        }
        Column(Modifier.weight(1f).padding(vertical = 4.dp)) {
            Text(
                when {
                    reply.unavailable -> localCopy("Original message deleted")
                    editing && compact -> localCopy("Edit")
                    else -> reply.author
                },
                Modifier.clearAndSetSemantics {
                    if (reply.unavailable) {
                        liveRegion = LiveRegionMode.Polite
                        contentDescription = localCopy("That reply is no longer available.")
                    } else if (editing) contentDescription = localCopy("Edit message")
                    else contentDescription = localCopy("Reply to") + " " + reply.author
                },
                maxLines = if (reply.unavailable) 2 else 1,
                color = if (reply.unavailable) Rose else if (editing) Quiet else Sky,
                style = MaterialTheme.typography.labelLarge,
                overflow = TextOverflow.Ellipsis,
            )
            if (!compact && !editing)
                Text(
                    if (reply.unavailable) localCopy("Cancel the reply to send your text.")
                    else reply.text.ifBlank { localCopy("Attachment") },
                    maxLines = if (reply.unavailable) 3 else 1,
                    color = Quiet,
                    style = MaterialTheme.typography.bodySmall,
                    overflow = TextOverflow.Ellipsis,
                )
        }
        IconButton(
            onClick = cancel,
            enabled = enabled,
            modifier = Modifier.size(CoronaStyle.minimumTarget),
        ) {
            Icon(Icons.Outlined.Close, localCopy(if (editing) "Cancel edit" else "Cancel reply"))
        }
    }
}

@Composable
private fun FailedMessage(
    draft: MessageDraft,
    message: PendingMessage,
    enabled: Boolean,
    retry: () -> Unit,
) {
    val missing = message.problem == "That reply is no longer available."
    Row(
        Modifier.fillMaxWidth().padding(start = CoronaStyle.compact),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }) {
            Text(
                localCopy(message.problem ?: "Not sent"),
                style = MaterialTheme.typography.labelLarge,
                color = Rose,
            )
            if (!draft.inComposer(message))
                Text(
                    message.message.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                    color = Quiet,
                )
        }
        TextButton(
            enabled = enabled || missing,
            onClick = { if (missing) draft.detachMissingReply(message) else retry() },
        ) {
            Text(localCopy(if (missing) "Cancel reply" else "Retry"))
        }
        IconButton(onClick = { draft.dismissFailure(message) }) {
            Icon(Icons.Outlined.Close, localCopy("Cancel"), tint = Quiet)
        }
    }
}

@Composable
internal fun ComposerButton(
    label: String,
    enabled: Boolean,
    onClick: () -> Unit,
    surface: Color = SentSurface,
    content: @Composable (Color) -> Unit,
) {
    FilledIconButton(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        modifier = Modifier.size(CoronaStyle.minimumTarget).semantics {
            contentDescription = localCopy(label)
        },
        colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = surface,
            contentColor = SentInk,
            disabledContainerColor = Line,
            disabledContentColor = Quiet,
        ),
    ) {
        content(LocalContentColor.current)
    }
}
