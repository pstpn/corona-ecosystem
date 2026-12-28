package org.pstpn.corona

import android.content.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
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
        if (sheet == "spaces") {
            SpaceSwitcher(hub, ::submit)
            return@ModalBottomSheet
        }
        Column(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(start = CoronaStyle.inset, end = CoronaStyle.inset, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        ) {
            Text(
                sheetTitle(sheet, item),
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
            )
            if (pending) LinearProgressIndicator(Modifier.fillMaxWidth())
            when (sheet) {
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

val ColorSheet = Panel

internal typealias SubmitAction = (suspend () -> Unit) -> Unit

@Composable
private fun SpaceSwitcher(hub: Hub, submit: SubmitAction) {
    val spaceId = hub.space.id
    var query by rememberSaveable(spaceId) { mutableStateOf("") }
    val list = rememberLazyListState()
    val needle = query.trim()
    val inChat = hub.tab == Destination.Chat
    val showRooms = inChat && !hub.direct
    val channelName = needle.removePrefix("#").trimStart()
    val rooms =
        if (showRooms) hub.rooms.filter { it.name.contains(channelName, ignoreCase = true) }
        else emptyList()
    val matches = hub.spaces.filter { it.name.contains(needle, ignoreCase = true) }
    fun pick(group: Obj) {
        submit {
            hub.close()
            if (group.id != spaceId) hub.reload(group.id)
            if (hub.space.id == group.id && hub.direct && hub.tab != Destination.Chat)
                hub.openTab(Destination.Chat)
        }
    }

    BoxWithConstraints(Modifier.fillMaxWidth().fillMaxHeight(.9f).imePadding()) {
        val showTitle = maxHeight >= 240.dp
        Column(Modifier.fillMaxSize().padding(horizontal = CoronaStyle.inset)) {
            if (showTitle)
                Text(
                    localCopy("Your spaces"),
                    Modifier.padding(bottom = CoronaStyle.gap).semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
            WorkspaceSearch(
                hint =
                    if (showRooms) localCopy("Find a channel, space or person")
                    else localCopy("Find a space or person"),
                query = query,
                onChange = {
                    query = it
                    list.requestScrollToItem(0)
                },
            )
            LazyColumn(
                state = list,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(bottom = CoronaStyle.inset),
            ) {
                if (rooms.isNotEmpty()) {
                    item { PickerHeading(localCopy("Channels") + " · " + hub.space.name) }
                    items(rooms, key = { "channel-" + it.id }) { Channel(hub, it) }
                }
                for (direct in listOf(false, true)) {
                    val groups = matches.filter { (it.optLong("peer") > 0) == direct }
                    if (groups.isEmpty()) continue
                    item {
                        PickerHeading(if (direct) localCopy("Direct messages") else localCopy("Spaces"))
                    }
                    items(groups, key = { "space-" + it.id }) { group ->
                        val current = group.id == spaceId
                        WorkspaceChoice(
                            title = group.name,
                            current = current,
                            unread =
                                if (current) hub.rooms.sumOf(hub::unread)
                                else group.optInt("unread"),
                            accent = Pearl,
                            onPick = { pick(group) },
                        ) {
                            Face(group.name, if (direct) group.optLong("peer") else group.id)
                        }
                    }
                }
                if (matches.isEmpty() && rooms.isEmpty())
                    item {
                        Text(
                            localCopy("No matches"),
                            Modifier.padding(vertical = CoronaStyle.inset).semantics {
                                liveRegion = LiveRegionMode.Polite
                            },
                            color = Quiet,
                        )
                    }
                if (needle.isEmpty())
                    item {
                        HorizontalDivider(Modifier.padding(vertical = CoronaStyle.gap))
                        if (inChat) {
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
                                if (showRooms)
                                    TextButton(onClick = { hub.panel("channel") }) {
                                        Text(localCopy("New channel"))
                                    }
                                TextButton(onClick = { hub.panel("members") }) {
                                    Text(localCopy("Members"))
                                }
                            }
                        }
                        Primary(localCopy("Create space")) { hub.panel("space") }
                        OutlinedButton(
                            onClick = { hub.panel("join") },
                            modifier = Modifier.fillMaxWidth().padding(top = CoronaStyle.compact),
                        ) {
                            Text(localCopy("Join with invitation"))
                        }
                    }
            }
        }
    }
}

@Composable
private fun PickerHeading(label: String) {
    Text(
        label,
        Modifier.padding(top = CoronaStyle.inset, bottom = CoronaStyle.compact).semantics { heading() },
        color = Quiet,
        style = MaterialTheme.typography.titleSmall,
    )
}

private fun sheetTitle(sheet: String, item: Obj): String =
    when (sheet) {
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
    if (item.picture)
        Thumb(hub, item, Modifier.fillMaxWidth().aspectRatio(1.25f), scale = ContentScale.Fit)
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
