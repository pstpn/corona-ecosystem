package org.pstpn.corona

import android.app.DatePickerDialog
import android.app.TimePickerDialog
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

@Composable
fun DateLine(label: String, value: Long, set: (Long) -> Unit) {
    val ctx = LocalContext.current
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        TextButton(
            onClick = {
                val calendar = Calendar.getInstance().apply { timeInMillis = value }
                DatePickerDialog(
                        ctx,
                        { _, year, month, day ->
                            calendar.set(year, month, day)
                            set(calendar.timeInMillis)
                        },
                        calendar.get(Calendar.YEAR),
                        calendar.get(Calendar.MONTH),
                        calendar.get(Calendar.DAY_OF_MONTH),
                    )
                    .show()
            }
        ) {
            Text(date(value, "d MMM yyyy"))
        }
        TextButton(
            onClick = {
                val calendar = Calendar.getInstance().apply { timeInMillis = value }
                TimePickerDialog(
                        ctx,
                        { _, hour, minute ->
                            calendar.set(Calendar.HOUR_OF_DAY, hour)
                            calendar.set(Calendar.MINUTE, minute)
                            set(calendar.timeInMillis)
                        },
                        calendar.get(Calendar.HOUR_OF_DAY),
                        calendar.get(Calendar.MINUTE),
                        true,
                    )
                    .show()
            }
        ) {
            Text(date(value, "HH:mm"))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Sheet(h: Hub) {
    val save = LocalSave.current
    val space = h.space
    val client = h.service ?: return
    val ctx = LocalContext.current
    val sheet = h.screen
    val item = h.selected
    var name by
        remember(sheet) {
            mutableStateOf(
                when (sheet) {
                    "editSpace" -> space.name
                    "account" -> h.me.name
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
    var place by remember(sheet) { mutableStateOf("") }
    var start by
        remember(sheet) { mutableLongStateOf((System.currentTimeMillis() / 60000 + 60) * 60000) }
    var end by remember(sheet) { mutableLongStateOf(start + 3600000) }
    var pending by remember(sheet) { mutableStateOf(false) }
    fun submit(fn: suspend () -> Unit) {
        if (pending) return
        pending = true
        h.run {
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
    val modal = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        )
    val danger = MaterialTheme.colorScheme.error
    ModalBottomSheet(onDismissRequest = h::close, sheetState = modal, containerColor = ColorSheet) {
        Column(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(start = 22.dp, end = 22.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val title =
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
            Text(
                title,
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
            )
            if (pending) LinearProgressIndicator(Modifier.fillMaxWidth())
            when (sheet) {
                "spaces" -> {
                    for (g in h.spaces) {
                        Row(
                            Modifier.fillMaxWidth()
                                .clickable {
                                    submit {
                                        h.close()
                                        h.reload(g.id)
                                    }
                                }
                                .heightIn(min = 55.dp),
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Face(g.name, g.id)
                            Text(g.name, Modifier.weight(1f))
                            if (g.optInt("unread") > 0)
                                Badge { Text(g.optInt("unread").toString()) }
                            if (g.id == space.id) Text(localCopy("Current"), color = Violet)
                        }
                    }
                    Primary(localCopy("Create space")) { h.panel("space") }
                    OutlinedButton(
                        onClick = { h.panel("join") },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(localCopy("Join with invitation"))
                    }
                }
                "rooms" -> {
                    for (r in h.rooms) Channel(h, r)
                    if (!h.direct) Primary(localCopy("Create channel")) { h.panel("channel") }
                    TextButton(onClick = { h.panel("members") }) { Text(localCopy("Members")) }
                    TextButton(onClick = { h.panel("spaces") }) { Text(localCopy("Switch space")) }
                }
                "account" -> {
                    Text("@" + h.me.text("handle") + " · " + client.endpoint, color = Quiet)
                    Field(localCopy("Display name"), name, { name = it })
                    Primary(localCopy("Save name"), name.isNotBlank()) {
                        submit {
                            client.api("/me", "PATCH", json("name" to name))
                            h.reload()
                            h.close()
                        }
                    }
                    TextButton(onClick = h::logout) { Text(localCopy("Sign out"), color = danger) }
                }
                "channel" -> {
                    Field(localCopy("Channel name"), name, { name = it })
                    Text(localCopy("Everyone in this space can read the channel."), color = Quiet)
                    Primary(localCopy("Create channel"), name.isNotBlank()) {
                        submit {
                            val result = client.api(h.path + "/rooms", "POST", json("name" to name))
                            h.reload()
                            h.openRoom(result.id)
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
                                            "color" to h.spaces.size % 6,
                                        ),
                                    )
                                h.close()
                                h.reload(result.id)
                            } else {
                                client.api(
                                    h.path,
                                    "PATCH",
                                    json(
                                        "name" to name,
                                        "about" to detail,
                                        "color" to space.optInt("color"),
                                    ),
                                )
                                h.close()
                                h.reload()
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
                            h.close()
                            h.reload(result.id)
                        }
                    }
                }
                "invite" -> {
                    Text(
                        localCopy("Anyone who joins can read this space’s history. Each link works once and expires in seven days."),
                        color = Quiet,
                    )
                    Primary(localCopy("Create invitation link")) {
                        submit {
                            val result = client.api(h.path + "/invites", "POST")
                            h.ticket = client.invitations + "#" + result.getString("invite")
                            h.panel("link")
                        }
                    }
                }
                "link" -> {
                    Text(if (h.ticket.startsWith("corona://")) localCopy("Wi-Fi invitation") else localCopy("Invitation ready"), color = Quiet)
                    Primary(localCopy("Share link")) { share(ctx, h.ticket) }
                    var copies by remember(h.ticket) { mutableIntStateOf(0) }
                    var copied by remember(h.ticket) { mutableStateOf(false) }
                    LaunchedEffect(copies) {
                        if (copies == 0) return@LaunchedEffect
                        copied = true
                        kotlinx.coroutines.delay(1600)
                        copied = false
                    }
                    TextButton(onClick = { copy(h.ticket); copies++ }) {
                        Text(localCopy(if (copied) "Copied" else "Copy link"))
                    }

                }
                "members" -> {
                    if (h.owner) Primary(localCopy("Invite someone")) { h.panel("invite") }
                    h.members.forEach { p ->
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
                            if (!h.direct && p.id != h.me.id) {
                                TextButton(
                                    onClick = {
                                        submit {
                                            val result =
                                                client.api(
                                                    h.path + "/direct",
                                                    "POST",
                                                    json("user" to p.id),
                                                )
                                            h.close()
                                            h.reload(result.id)
                                            h.openTab(1)
                                        }
                                    }
                                ) {
                                    Text(localCopy("Chat"))
                                }
                            }
                            if (h.direct) Unit
                            else if (p.id == space.optLong("owner")) Text(localCopy("Owner"), color = Violet)
                            else if (h.owner || h.me.id == p.id)
                                TextButton(onClick = { h.panel("remove", p) }) {
                                    Text(if (h.owner) localCopy("Remove") else localCopy("Leave"), color = danger)
                                }
                        }
                    }
                    if (h.direct) {
                        val mine = space.optInt("pausedByMe") == 1
                        TextButton(
                            onClick = {
                                submit {
                                    client.api(h.path + "/pause", "POST", json("paused" to !mine))
                                    h.close()
                                    h.reload()
                                }
                            }
                        ) {
                            Text(if (mine) localCopy("Resume conversation") else localCopy("Pause conversation"))
                        }
                        TextButton(onClick = { save(h.path + "/export", "Corona.zip") }) {
                            Text(localCopy("Export conversation"))
                        }
                    }
                    if (h.owner) {
                        TextButton(onClick = { h.panel("editSpace") }) { Text(localCopy("Edit space")) }
                        TextButton(onClick = { save(h.path + "/export", "Corona.zip") }) {
                            Text(localCopy("Export space"))
                        }
                        TextButton(onClick = { h.panel("revoke") }) {
                            Text(localCopy("Revoke unused invites"))
                        }
                    }
                }
                "plan" -> {
                    Field(localCopy("Title"), name, { name = it })
                    DateLine(localCopy("Starts"), start) {
                        start = it
                        if (it >= end) end = it + 3600000
                    }
                    DateLine(localCopy("Ends"), end) { end = it }
                    Field(localCopy("Location"), place, { place = it })
                    Field(localCopy("Details"), detail, { detail = it }, lines = 5)
                    val target = if (h.tab == 1) h.room else h.rooms.firstOrNull()
                    Primary(localCopy("Announce in #") + target?.name, name.isNotBlank() && end > start) {
                        submit {
                            client.api(
                                h.path + "/events",
                                "POST",
                                json(
                                    "title" to name,
                                    "location" to place,
                                    "details" to detail,
                                    "start" to start,
                                    "end" to end,
                                    "room" to (target?.id ?: 0),
                                ),
                            )
                            h.close()
                            h.reload()
                        }
                    }
                }
                "event" -> {
                    val event = h.events.firstOrNull { it.id == item.id } ?: item
                    Text(
                        date(event.start, "EEE, d MMM yyyy · HH:mm") +
                            " – " +
                            date(event.end, "d MMM HH:mm"),
                        color = Quiet,
                    )
                    if (event.text("location").isNotEmpty()) Text(event.text("location"))
                    if (event.text("details").isNotEmpty()) Text(event.text("details"))
                    val attending =
                        h.responses
                            .filter {
                                it.optLong("event") == event.id && it.text("status") == "going"
                            }
                            .map { it.optLong("user") }
                    Text(attendanceLabel(attending.size), fontWeight = FontWeight.Bold)
                    Text(
                        h.members.filter { it.id in attending }.joinToString(", ") { it.name },
                        color = Quiet,
                    )
                    if (event.end > System.currentTimeMillis()) Vote(h, event)
                    h.rooms
                        .firstOrNull { it.id == event.optLong("room") }
                        ?.let { room ->
                            TextButton(
                                onClick = {
                                    h.close()
                                    h.call(room)
                                },
                                enabled = !h.paused,
                            ) {
                                Text(localCopy("Open channel call"), color = Iris)
                            }
                        }
                    OutlinedButton(
                        onClick = {
                            save(h.path + "/events/" + item.id + "/calendar.ics", "Event.ics")
                        }
                    ) {
                        Text(localCopy("Save calendar file"))
                    }
                    if (!client.nearby)
                        TextButton(
                            onClick = {
                                share(
                                    ctx,
                                    client.origin +
                                        "/events?space=" +
                                        space.id +
                                        "&event=" +
                                        item.id,
                                )
                            }
                        ) {
                            Text(localCopy("Share link"))
                        }
                    if (h.owner || item.optLong("user") == h.me.id)
                        TextButton(onClick = { h.panel("cancelEvent", item) }) {
                            Text(localCopy("Cancel event"), color = danger)
                        }
                }
                "file" -> {
                    if (item.picture) Thumb(h, item, Modifier.fillMaxWidth().aspectRatio(1.77f))
                    Primary(localCopy("Save file")) { save(h.path + "/files/" + item.id, item.name) }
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
                    if (h.owner || item.optLong("user") == h.me.id)
                        TextButton(onClick = { h.panel("deleteFile", item) }) {
                            Text(localCopy("Delete file"), color = danger)
                        }
                }
                "post" -> {
                    Text(item.text("text").take(240), maxLines = 4, color = Quiet)
                    FlowRow {
                        listOf("👍", "❤️", "🔥", "🙌", "😂", "✅").forEach { emoji ->
                            IconButton(
                                onClick = {
                                    submit {
                                        client.api(
                                            h.path + "/messages/" + item.id + "/react",
                                            "POST",
                                            json("emoji" to emoji),
                                        )
                                        h.close()
                                        h.refresh()
                                    }
                                }
                            ) {
                                Text(emoji)
                            }
                        }
                    }
                    Primary(localCopy("Reply")) {
                        h.reply = item
                        h.close()
                    }
                    if (item.text("text").isNotEmpty()) {
                        TextButton(
                            onClick = {
                                copy(item.text("text"))
                                h.close()
                            }
                        ) {
                            Text(localCopy("Copy message"))
                        }
                        if (item.optLong("user") == h.me.id)
                            TextButton(onClick = { h.panel("editPost", item) }) {
                                Text(localCopy("Edit message"))
                            }
                    }
                    if (h.owner || item.optLong("user") == h.me.id)
                        TextButton(onClick = { h.panel("deletePost", item) }) {
                            Text(localCopy("Remove message"), color = danger)
                        }
                }
                "editPost" -> {
                    Field(localCopy("Message"), detail, { detail = it }, lines = 6)
                    Primary(localCopy("Save"), detail.isNotBlank()) {
                        submit {
                            client.api(
                                h.path + "/messages/" + item.id,
                                "PATCH",
                                json("text" to detail),
                            )
                            h.close()
                            h.refresh()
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
                        TextButton(onClick = h::close) { Text(localCopy("Go back")) }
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
                                    client.api(h.path + resource, "DELETE")
                                    h.close()
                                    h.reload()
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

val ColorSheet = androidx.compose.ui.graphics.Color(0xFF1B1921)
