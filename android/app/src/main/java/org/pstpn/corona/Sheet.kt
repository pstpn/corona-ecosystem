package org.pstpn.corona

import android.content.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.util.*

fun share(context: Context, content: String) {
    context.startActivity(
        Intent.createChooser(
            Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, content)
            },
            localCopy("Share"),
        )
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Sheet(hub: Hub) {
    val space = hub.space
    val client = hub.service ?: return
    val ctx = LocalContext.current
    val sheet = hub.screen
    val item = hub.selected
    var name by
        remember(sheet) {
            mutableStateOf(
                when (sheet) {
                    "editSpace" -> space.name
                    "account" -> hub.me.name
                    else -> ""
                }
            )
        }
    var detail by
        remember(sheet) {
            mutableStateOf(
                when (sheet) {
                    "editSpace" -> space.text("about")
                    "editPost" -> item.text("text")
                    else -> ""
                }
            )
        }
    var pending by remember(sheet) { mutableStateOf(false) }
    fun submit(fn: suspend () -> Unit) {
        if (pending) return
        pending = true
        hub.run {
            try {
                fn()
            } finally {
                pending = false
            }
        }
    }
    fun copy(v: String) {
        ctx.getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("Corona", v))
    }
    val modal =
        rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        )
    val danger = MaterialTheme.colorScheme.error
    ModalBottomSheet(
        onDismissRequest = hub::close,
        sheetState = modal,
        containerColor = ColorSheet,
    ) {
        Column(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(start = 22.dp, end = 22.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                sheetTitle(sheet, item),
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
            )
            if (pending) LinearProgressIndicator(Modifier.fillMaxWidth())
            when (sheet) {
                "spaces" -> {
                    var query by remember { mutableStateOf("") }
                    Field(localCopy("Find a space or person"), query, { query = it })
                    val matching =
                        hub.spaces.filter { it.name.contains(query.trim(), ignoreCase = true) }
                    val channels =
                        if (hub.tab == Destination.Chat && !hub.direct)
                            hub.rooms.filter {
                                it.name.contains(query.trim().removePrefix("#"), ignoreCase = true)
                            }
                        else emptyList()
                    if (channels.isNotEmpty()) {
                        Text(localCopy("Channels"), color = Quiet)
                        for (room in channels) Channel(hub, room, selected = room.id == hub.rid)
                    }
                    if (matching.isEmpty() && channels.isEmpty())
                        Text(localCopy("No matching spaces or people"), color = Quiet)
                    if (matching.isNotEmpty()) Text(localCopy("Spaces"), color = Quiet)
                    for (g in matching.sortedBy { it.optLong("peer") > 0 }) {
                        Row(
                            Modifier.fillMaxWidth()
                                .clickable {
                                    submit {
                                        hub.close()
                                        hub.reload(g.id)
                                        if (hub.direct) hub.openTab(Destination.Chat)
                                    }
                                }
                                .heightIn(min = 55.dp),
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Face(g.name, g.id)
                            Column(Modifier.weight(1f)) {
                                Text(g.name)
                                if (g.optLong("peer") > 0)
                                    Text(
                                        localCopy("Direct conversation"),
                                        color = Quiet,
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                            }
                            if (g.optInt("unread") > 0)
                                Badge { Text(g.optInt("unread").toString()) }
                            if (g.id == space.id) Text(localCopy("Current"), color = Pearl)
                        }
                    }
                    if (hub.tab == Destination.Chat) {
                        if (!hub.direct)
                            TextButton(onClick = { hub.panel("channel") }) {
                                Text(localCopy("New channel"))
                            }
                        TextButton(onClick = { hub.panel("members") }) {
                            Text(localCopy("Members"))
                        }
                    }
                    Primary(localCopy("Create space")) { hub.panel("space") }
                    OutlinedButton(
                        onClick = { hub.panel("join") },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(localCopy("Join with invitation"))
                    }
                }
                "rooms" -> {
                    for (room in hub.rooms) Channel(hub, room, selected = room.id == hub.rid)
                    if (!hub.direct) Primary(localCopy("Create channel")) { hub.panel("channel") }
                    TextButton(onClick = { hub.panel("members") }) { Text(localCopy("Members")) }
                    TextButton(onClick = { hub.panel("spaces") }) {
                        Text(localCopy("Switch space"))
                    }
                }
                "account" -> {
                    Text("@" + hub.me.text("handle") + " · " + client.endpoint, color = Quiet)
                    NotificationSettings(hub)
                    Field(localCopy("Display name"), name, { name = it })
                    Primary(localCopy("Save name"), name.isNotBlank()) {
                        submit {
                            client.api("/me", "PATCH", json("name" to name))
                            hub.reload()
                            hub.close()
                        }
                    }
                    TextButton(onClick = hub::logout) {
                        Text(localCopy("Sign out"), color = danger)
                    }
                }
                "channel" -> {
                    Field(localCopy("Channel name"), name, { name = it })
                    Text(localCopy("Everyone in this space can read the channel."), color = Quiet)
                    Primary(localCopy("Create channel"), name.isNotBlank()) {
                        submit {
                            val result =
                                client.api(hub.path + "/rooms", "POST", json("name" to name))
                            hub.reload()
                            hub.openRoom(result.id)
                        }
                    }
                }
                "space",
                "editSpace" -> {
                    Field(localCopy("Space name"), name, { name = it })
                    Field(localCopy("Description"), detail, { detail = it }, lines = 4)
                    Primary(localCopy("Save space"), name.isNotBlank()) {
                        submit {
                            if (sheet == "space") {
                                val result =
                                    client.api(
                                        "/spaces",
                                        "POST",
                                        json(
                                            "name" to name,
                                            "about" to detail,
                                            "color" to hub.spaces.size % 6,
                                        ),
                                    )
                                hub.close()
                                hub.reload(result.id)
                            } else {
                                client.api(
                                    hub.path,
                                    "PATCH",
                                    json(
                                        "name" to name,
                                        "about" to detail,
                                        "color" to space.optInt("color"),
                                    ),
                                )
                                hub.close()
                                hub.reload()
                            }
                        }
                    }
                }
                "join" -> {
                    Field(localCopy("Link or invitation code"), name, { name = it })
                    Primary(localCopy("Join"), name.isNotBlank()) {
                        submit {
                            var token = name.trim()
                            if (token.contains("://")) {
                                val (origin, code) = Service.address(token)
                                require(origin == client.origin) {
                                    localCopy("Sign in on the server that sent this invitation.")
                                }
                                token = code
                            }
                            val result = client.api("/join", "POST", json("invite" to token))
                            hub.close()
                            hub.reload(result.id)
                        }
                    }
                }
                "invite" -> {
                    Text(
                        localCopy(
                            "Anyone who joins can read this space’s history. Each link works once and expires in seven days."
                        ),
                        color = Quiet,
                    )
                    Primary(localCopy("Create invitation link")) {
                        submit {
                            val result = client.api(hub.path + "/invites", "POST")
                            hub.ticket = client.invitations + "#" + result.getString("invite")
                            hub.panel("link")
                        }
                    }
                }
                "link" -> {
                    Text(
                        if (hub.ticket.startsWith("corona://")) localCopy("Wi-Fi invitation")
                        else localCopy("Invitation ready"),
                        color = Quiet,
                    )
                    Primary(localCopy("Share link")) { share(ctx, hub.ticket) }
                    var copies by remember(hub.ticket) { mutableIntStateOf(0) }
                    var copied by remember(hub.ticket) { mutableStateOf(false) }
                    LaunchedEffect(copies) {
                        if (copies == 0) return@LaunchedEffect
                        copied = true
                        kotlinx.coroutines.delay(1600)
                        copied = false
                    }
                    TextButton(
                        onClick = {
                            copy(hub.ticket)
                            copies++
                        }
                    ) {
                        Text(localCopy(if (copied) "Copied" else "Copy link"))
                    }
                }
                "members" -> MemberActions(hub, ::submit)
                "plan" -> PlanEvent(hub, ::submit)
                "event" -> EventDetails(hub, item)
                "file" -> FileActions(hub, item)
                "post" -> MessageActions(hub, item, ::copy, ::submit)
                "editPost" -> {
                    Field(localCopy("Message"), detail, { detail = it }, lines = 6)
                    Primary(localCopy("Save"), detail.isNotBlank()) {
                        submit {
                            client.api(
                                hub.path + "/messages/" + item.id,
                                "PATCH",
                                json("text" to detail),
                            )
                            hub.close()
                            hub.refresh()
                        }
                    }
                }
                "deleteFile",
                "deletePost",
                "cancelEvent",
                "remove",
                "revoke" -> {
                    Text(localCopy("This affects everyone in the space."), color = Quiet)
                    Row {
                        TextButton(onClick = hub::close) { Text(localCopy("Go back")) }
                        TextButton(
                            onClick = {
                                submit {
                                    val resource =
                                        when (sheet) {
                                            "deleteFile" -> "/files/" + item.id
                                            "deletePost" -> "/messages/" + item.id
                                            "cancelEvent" -> "/events/" + item.id
                                            "remove" -> "/members/" + item.id
                                            else -> "/invites"
                                        }
                                    client.api(hub.path + resource, "DELETE")
                                    hub.close()
                                    hub.reload()
                                }
                            }
                        ) {
                            Text(localCopy("Confirm"), color = danger)
                        }
                    }
                }
            }
        }
    }
}

val ColorSheet = androidx.compose.ui.graphics.Color(0xFF191B22)

internal typealias SubmitAction = (suspend () -> Unit) -> Unit

private fun sheetTitle(sheet: String, item: Obj): String =
    when (sheet) {
        "spaces" -> localCopy("Your spaces")
        "account" -> localCopy("Account")
        "space" -> localCopy("New space")
        "editSpace" -> localCopy("Space settings")
        "channel" -> localCopy("New channel")
        "join" -> localCopy("Join a space")
        "rooms" -> localCopy("Channels")
        "invite" -> localCopy("Invite someone")
        "members" -> localCopy("Members")
        "link" -> localCopy("Invitation ready")
        "post" -> localCopy("Message")
        "editPost" -> localCopy("Edit message")
        "plan" -> localCopy("Plan an event")
        "file" -> item.name
        "event" -> item.title
        "deletePost" -> localCopy("Remove this message?")
        "deleteFile" -> localCopy("Delete this file?")
        "cancelEvent" -> localCopy("Cancel this event?")
        "remove" -> localCopy("Remove") + " " + item.name + "?"
        else -> localCopy("Confirm")
    }

@Composable
private fun MemberActions(hub: Hub, submit: SubmitAction) {
    val client = hub.service ?: return
    val space = hub.space
    val save = LocalSave.current
    val danger = MaterialTheme.colorScheme.error
    if (hub.owner) Primary(localCopy("Invite someone")) { hub.panel("invite") }
    hub.members.forEach { p ->
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Face(p.name, p.id)
            Column(Modifier.weight(1f)) {
                Text(p.name)
                Text("@" + p.text("handle"), color = Quiet)
            }
            if (!hub.direct && p.id != hub.me.id) {
                TextButton(
                    onClick = {
                        submit {
                            val result =
                                client.api(
                                    hub.path + "/direct",
                                    "POST",
                                    json("user" to p.id),
                                )
                            hub.close()
                            hub.reload(result.id)
                            hub.openTab(Destination.Chat)
                        }
                    }
                ) {
                    Text(localCopy("Chat"))
                }
            }
            if (hub.direct) Unit
            else if (p.id == space.optLong("owner")) Text(localCopy("Owner"), color = Pearl)
            else if (hub.owner || hub.me.id == p.id)
                TextButton(onClick = { hub.panel("remove", p) }) {
                    Text(if (hub.owner) localCopy("Remove") else localCopy("Leave"), color = danger)
                }
        }
    }
    if (hub.direct) {
        val mine = space.optInt("pausedByMe") == 1
        TextButton(
            onClick = {
                submit {
                    client.api(hub.path + "/pause", "POST", json("paused" to !mine))
                    hub.close()
                    hub.reload()
                }
            }
        ) {
            Text(if (mine) localCopy("Resume conversation") else localCopy("Pause conversation"))
        }
        TextButton(onClick = { save(hub.path + "/export", "Corona.zip") }) {
            Text(localCopy("Export conversation"))
        }
    }
    if (hub.owner) {
        TextButton(onClick = { hub.panel("editSpace") }) { Text(localCopy("Edit space")) }
        TextButton(onClick = { save(hub.path + "/export", "Corona.zip") }) {
            Text(localCopy("Export space"))
        }
        TextButton(onClick = { hub.panel("revoke") }) {
            Text(localCopy("Revoke unused invites"))
        }
    }
}

@Composable
private fun FileActions(hub: Hub, item: Obj) {
    val client = hub.service ?: return
    val space = hub.space
    val ctx = LocalContext.current
    val save = LocalSave.current
    val danger = MaterialTheme.colorScheme.error
    if (item.picture) Thumb(hub, item, Modifier.fillMaxWidth().aspectRatio(1.77f))
    Primary(localCopy("Save file")) { save(hub.path + "/files/" + item.id, item.name) }
    if (!client.nearby)
        TextButton(
            onClick = {
                share(
                    ctx,
                    client.origin + "/drive?space=" + space.id + "&file=" + item.id,
                )
            }
        ) {
            Text(localCopy("Share link"))
        }
    if (hub.owner || item.optLong("user") == hub.me.id)
        TextButton(onClick = { hub.panel("deleteFile", item) }) {
            Text(localCopy("Delete file"), color = danger)
        }
}

@Composable
private fun MessageActions(hub: Hub, item: Obj, copy: (String) -> Unit, submit: SubmitAction) {
    val danger = MaterialTheme.colorScheme.error
    Text(item.text("text").take(240), maxLines = 4, color = Quiet)
    FlowRow {
        listOf("👍", "❤️", "🔥", "🙌", "😂", "✅").forEach { emoji ->
            IconButton(
                onClick = {
                    submit {
                        hub.react(item, emoji)
                        hub.close()
                    }
                }
            ) {
                Text(emoji)
            }
        }
    }
    Primary(localCopy("Reply"), ready = !hub.paused) {
        hub.replyTo(item)
        hub.close()
    }
    if (item.text("text").isNotEmpty()) {
        TextButton(
            onClick = {
                copy(item.text("text"))
                hub.close()
            }
        ) {
            Text(localCopy("Copy message"))
        }
        if (item.optLong("user") == hub.me.id)
            TextButton(onClick = { hub.panel("editPost", item) }) {
                Text(localCopy("Edit message"))
            }
    }
    if (hub.owner || item.optLong("user") == hub.me.id)
        TextButton(onClick = { hub.panel("deletePost", item) }) {
            Text(localCopy("Remove message"), color = danger)
        }
}
