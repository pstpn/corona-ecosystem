package org.pstpn.corona

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable
fun MessageComposer(hub: Hub, compact: Boolean, onSent: () -> Unit) {
    if (hub.paused) {
        TextButton(onClick = { hub.panel("members") }) {
            Text(localCopy("Conversation paused"), color = Quiet)
        }
        return
    }

    val draft = hub.history.draft
    val enabled = hub.room != null
    val pickFile = LocalUpload.current
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val prompt = localCopy("Message")
    val shape = RoundedCornerShape(CoronaStyle.radiusLarge)
    var focused by remember { mutableStateOf(false) }
    val outline by
        animateColorAsState(
            targetValue = if (focused) Sky.copy(.55f) else Line,
            animationSpec = tween(CoronaStyle.response),
            label = "Message focus",
        )
    val lines =
        when {
            compact -> 1
            LocalDensity.current.fontScale > 1.3f -> 2
            else -> 4
        }
    LaunchedEffect(draft.reply?.id) {
        if (draft.reply != null && enabled) {
            focus.requestFocus()
            keyboard?.show()
        }
    }

    val reply = draft.reply
    val cancel: () -> Unit = {
        draft.reply = null
        focus.requestFocus()
    }
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = CoronaStyle.gap, vertical = if (compact) 4.dp else CoronaStyle.compact)
    ) {
        if (draft.tooLong) {
            Text(
                localCopy("Write a message up to 8,000 characters."),
                Modifier.padding(bottom = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
                color = Rose,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Column(Modifier.fillMaxWidth().background(Panel, shape).border(1.dp, outline, shape)) {
            if (!compact && reply != null) {
                ReplyPreview(reply, Modifier.fillMaxWidth().padding(start = CoronaStyle.gap), cancel)
                HorizontalDivider(Modifier.padding(horizontal = CoronaStyle.gap))
            }
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
            ) {
                IconButton(
                    onClick = pickFile,
                    enabled = enabled && !hub.busy,
                    modifier = Modifier.size(CoronaStyle.minimumTarget),
                    colors = IconButtonDefaults.iconButtonColors(contentColor = Sky),
                ) {
                    Icon(Icons.Outlined.Add, localCopy("Attach file"))
                }
                if (compact && reply != null) {
                    ReplyPreview(reply, Modifier.fillMaxWidth(.32f), cancel, compact = true)
                }
                BasicTextField(
                    value = draft.text,
                    onValueChange = { draft.text = it },
                    enabled = enabled,
                    modifier =
                        Modifier.weight(1f)
                            .focusRequester(focus)
                            .onFocusChanged { focused = it.isFocused }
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
                            if (draft.text.isEmpty())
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
                // Keep the text column and cursor still when the first character arrives.
                SendButton(draft, enabled) { hub.sendMessage(onSent) }
            }
        }
    }
}

@Composable
private fun ReplyPreview(
    reply: Reply,
    modifier: Modifier,
    cancel: () -> Unit,
    compact: Boolean = false,
) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(
                reply.author,
                Modifier.clearAndSetSemantics {
                    contentDescription = localCopy("Reply to") + " " + reply.author
                },
                maxLines = 1,
                color = Sky,
                style = MaterialTheme.typography.labelLarge,
                overflow = TextOverflow.Ellipsis,
            )
            if (!compact)
                Text(
                    reply.text.ifBlank { localCopy("Attachment") },
                    maxLines = 1,
                    color = Quiet,
                    style = MaterialTheme.typography.bodySmall,
                    overflow = TextOverflow.Ellipsis,
                )
        }
        IconButton(onClick = cancel) {
            Icon(Icons.Outlined.Close, localCopy("Cancel reply"), tint = Quiet)
        }
    }
}

@Composable
private fun SendButton(draft: MessageDraft, enabled: Boolean, send: () -> Unit) {
    var showProgress by remember { mutableStateOf(false) }
    LaunchedEffect(draft.sending) {
        showProgress = false
        if (draft.sending) {
            delay(CoronaStyle.transition.toLong())
            showProgress = true
        }
    }
    FilledIconButton(
        onClick = send,
        enabled = enabled && draft.canSend,
        colors = IconButtonDefaults.filledIconButtonColors(containerColor = Sky, contentColor = Coal),
        modifier = Modifier.semantics { contentDescription = localCopy("Send message") },
    ) {
        if (showProgress && draft.sending) {
            CircularProgressIndicator(
                modifier = Modifier.size(19.dp),
                strokeWidth = 2.dp,
                color = Sky,
            )
        } else {
            Icon(Icons.AutoMirrored.Outlined.Send, null)
        }
    }
}
