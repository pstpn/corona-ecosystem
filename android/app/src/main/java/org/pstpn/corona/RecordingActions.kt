package org.pstpn.corona

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp

@Composable
internal fun RecordingFileRow(
    hub: Hub,
    file: Obj,
    audio: RecordingPlayer,
    modifier: Modifier = Modifier,
    inList: Boolean = true,
) {
    val current = audio.current?.takeIf { it.id == file.id }
    val label = if (audio.playbackAllowed) current.playLabel() else localCopy("Voice message options")
    val menu = remember(file.id) { mutableStateOf(false) }
    // Drive always presents the underlying file, including voice messages.
    val style = RecordingStyle.File
    Column(
        modifier.fillMaxWidth()
            .padding(vertical = if (inList) CoronaStyle.compact else 0.dp)
            .clip(style.shape).background(style.surface)
            .combinedClickable(
                role = Role.Button, onClickLabel = label,
                onClick = { if (audio.playbackAllowed) audio.toggle(file) else menu.value = true },
                onLongClickLabel = localCopy("Voice message options"), onLongClick = { menu.value = true },
            )
            .semantics { contentDescription = label + " · " + file.name },
    ) {
        RecordingRow(
            file.id, file.name, file.optLong("size"), audio, current,
            preview = remember(file) { AudioPreview.read(file) },
            motion = hub.foreground, menu = menu,
            menuActions = { close -> RecordingOptions(hub, file, close) },
        )
    }
}

@Composable
internal fun RecordingOptions(
    hub: Hub,
    file: Obj,
    close: () -> Unit,
    notes: VoiceNotes? = null,
    post: Long? = null,
) {
    val context = LocalContext.current
    fun copy(value: String) {
        context.getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("Corona", value))
    }
    if (notes != null && post != null) {
        val state = notes.visible[file.id]
        RecordingAction(
            transcriptAction(state),
            icon = { Icon(painterResource(R.drawable.voice_text), null, tint = RecordingStyle.Voice.cloud) },
            rays = state == null,
            popup = true,
            onClick = {
                close()
                if (hub.chatActive && hub.history.message(post)?.optLong("file") == file.id)
                    notes.toggle(file, post)
            },
        )
        notes.result(file.id)?.let { result ->
            RecordingAction(
                "Copy transcript",
                icon = { Icon(painterResource(R.drawable.message_copy), null, tint = Quiet) },
                popup = true,
                onClick = { copy(result.text); close() },
            )
        }
    }
    RecordingFileActions(hub, file, copy = ::copy, close = close, popup = true)
    if (notes == null && (hub.owner || file.optLong("user") == hub.me.id)) {
        RecordingAction(
            "Delete file",
            icon = { Icon(painterResource(R.drawable.message_delete), null, tint = Rose) },
            popup = true,
            destructive = true,
            onClick = {
                close()
                hub.panel("deleteFile", file)
            },
        )
    }
}

@Composable
internal fun RecordingMessageActions(
    hub: Hub,
    message: Obj,
    file: Obj,
    notes: VoiceNotes,
    copy: (String) -> Unit,
) {
    val result = notes.result(file.id)
    val state = notes.visible[file.id]
    var languages by remember(message.id, file.id) { mutableStateOf(false) }

    fun recognize(language: String) {
        if (hub.screen != "post" || hub.currentMessage(message)?.optLong("file") != file.id) return
        hub.close()
        notes.transcribe(file, message.id, language)
    }

    if (result != null)
        RecordingAction(
            "Copy transcript",
            icon = { Icon(painterResource(R.drawable.message_copy), null, tint = Apricot) },
            onClick = {
                copy(result.text)
                hub.close()
            },
        )
    if (state !is Transcript.Pending) {
        Box {
            RecordingAction(
                "Transcript language",
                icon = { Icon(painterResource(R.drawable.voice_text), null, tint = Apricot) },
                trailingIcon = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (result != null) Text(result.language.uppercase(), color = Quiet)
                        Icon(Icons.Outlined.ArrowDropDown, null, tint = Quiet)
                    }
                },
                onClick = { languages = true },
            )
            DropdownMenu(
                expanded = languages,
                onDismissRequest = { languages = false },
                shape = RoundedCornerShape(CoronaStyle.radius),
                containerColor = Panel,
            ) {
                for ((code, language) in listOf(
                    "auto" to localCopy("Automatic"), "ru" to "Русский",
                    "en" to "English", "uk" to "Українська",
                )) {
                    val current = (result?.hint ?: "auto") == code
                    DropdownMenuItem(
                        text = { Text(language) },
                        trailingIcon = { if (current) Icon(Icons.Outlined.Check, localCopy("Current"), tint = Apricot) },
                        modifier = Modifier.pressRays(enabled = !current).semantics { selected = current },
                        onClick = {
                            languages = false
                            if (!current || result == null) recognize(code)
                        },
                    )
                }
            }
        }
        if (result != null || state is Transcript.Problem && state.code !in listOf("unsupported", "long", "format"))
            RecordingAction(
                "Retry",
                icon = { Icon(Icons.Outlined.Refresh, null, tint = Apricot) },
                onClick = { recognize(result?.hint ?: "auto") },
            )
    }
    RecordingFileActions(hub, file, copy, close = hub::close)
}

@Composable
private fun RecordingFileActions(
    hub: Hub,
    file: Obj,
    copy: (String) -> Unit,
    close: () -> Unit,
    popup: Boolean = false,
) {
    val save = LocalSave.current
    val context = LocalContext.current
    val client = hub.service ?: return
    val path = hub.path + "/files/" + file.id
    RecordingAction(
        "Save file",
        icon = { SaveFileSymbol(Quiet) },
        popup = popup,
        enabled = !hub.busy,
        onClick = {
            close()
            save(path, file.name)
        },
    )
    if (!client.nearby) {
        val link = client.origin + "/drive?space=" + hub.space.id + "&file=" + file.id
        RecordingAction(
            "Copy link",
            icon = { Icon(painterResource(R.drawable.message_copy), null, tint = Quiet) },
            popup = popup,
            onClick = { copy(link); close() },
        )
        RecordingAction(
            "Share link",
            icon = { Icon(Icons.Outlined.Share, null, tint = Quiet) },
            popup = popup,
            onClick = { close(); share(context, link) },
        )
    }
}

@Composable
private fun RecordingAction(
    label: String,
    icon: @Composable () -> Unit,
    trailingIcon: (@Composable () -> Unit)? = null,
    enabled: Boolean = true,
    destructive: Boolean = false,
    rays: Boolean = true,
    popup: Boolean = false,
    onClick: () -> Unit,
) {
    DropdownMenuItem(
        text = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(if (popup) 12.dp else CoronaStyle.compact),
            ) {
                Box(Modifier.size(if (popup) 22.dp else 20.dp), contentAlignment = Alignment.Center) {
                    icon()
                }
                Text(
                    localCopy(label),
                    color = if (!enabled) Quiet else if (destructive) Rose else Snow,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        },
        contentPadding = PaddingValues(horizontal = if (popup) 16.dp else CoronaStyle.compact),
        trailingIcon = trailingIcon,
        enabled = enabled,
        modifier = Modifier.pressRays(enabled = enabled && rays && !destructive),
        onClick = onClick,
    )
}
