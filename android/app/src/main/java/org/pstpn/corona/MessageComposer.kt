package org.pstpn.corona

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable
fun MessageComposer(hub: Hub, compact: Boolean, onSent: () -> Unit) {
    if (hub.paused) {
        Text(localCopy("Conversation paused"), Modifier.padding(15.dp), color = Quiet)
        return
    }

    val draft = hub.history.draft
    val enabled = hub.room != null
    val pickFile = LocalUpload.current
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val prompt = localCopy("Message")
    val lines =
        when {
            compact -> 1
            LocalDensity.current.fontScale > 1.3f -> 2
            else -> 5
        }
    LaunchedEffect(draft.reply?.id) {
        if (draft.reply != null && enabled) {
            focus.requestFocus()
            keyboard?.show()
        }
    }

    if (draft.tooLong) {
        Text(
            localCopy("Write a message up to 8,000 characters."),
            Modifier.padding(horizontal = 18.dp),
            color = Rose,
            style = MaterialTheme.typography.bodySmall,
        )
    }

    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = if (compact) 4.dp else 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        IconButton(
            onClick = pickFile,
            enabled = enabled && !hub.busy,
            modifier = Modifier.background(Panel, CircleShape),
        ) {
            Icon(Icons.Outlined.Add, localCopy("Attach file"), tint = Sky)
        }
        Column(Modifier.weight(1f).background(Panel, RoundedCornerShape(24.dp))) {
            val reply = draft.reply
            val cancel: () -> Unit = {
                draft.reply = null
                focus.requestFocus()
            }
            if (!compact && reply != null) {
                ReplyPreview(reply, Modifier.fillMaxWidth().padding(top = 5.dp), cancel)
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                if (compact && reply != null) {
                    ReplyPreview(reply, Modifier.fillMaxWidth(.37f), cancel)
                }
                BasicTextField(
                    value = draft.text,
                    onValueChange = { draft.text = it },
                    enabled = enabled,
                    modifier =
                        Modifier.weight(1f).focusRequester(focus).semantics {
                            contentDescription = prompt
                        },
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = Snow),
                    maxLines = lines,
                    cursorBrush = SolidColor(Sky),
                    decorationBox = { input ->
                        Box(
                            Modifier.fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 12.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            if (draft.text.isEmpty()) Text(prompt, color = Quiet)
                            input()
                        }
                    },
                )
                if (draft.text.isNotBlank() || draft.sending) {
                    SendButton(draft, enabled) { hub.sendMessage(onSent) }
                }
            }
        }
    }
}

@Composable
private fun ReplyPreview(reply: Reply, modifier: Modifier, cancel: () -> Unit) {
    Row(modifier.padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(3.dp).height(32.dp).background(Sky, RoundedCornerShape(2.dp)))
        Column(Modifier.weight(1f).padding(start = 9.dp)) {
            Text(
                reply.author,
                Modifier.semantics {
                    contentDescription = localCopy("Reply to") + " " + reply.author
                },
                maxLines = 1,
                color = Sky,
                style = MaterialTheme.typography.labelMedium,
                overflow = TextOverflow.Ellipsis,
            )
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
            delay(210)
            showProgress = true
        }
    }
    FilledIconButton(onClick = send, enabled = enabled && draft.canSend) {
        if (showProgress && draft.sending) {
            CircularProgressIndicator(
                modifier = Modifier.size(19.dp),
                strokeWidth = 2.dp,
                color = Sky,
            )
        } else {
            Icon(Icons.AutoMirrored.Outlined.Send, localCopy("Send message"))
        }
    }
}
