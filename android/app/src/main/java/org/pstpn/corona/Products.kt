package org.pstpn.corona

import android.graphics.BitmapFactory
import android.text.format.Formatter
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.List
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.text.SimpleDateFormat
import java.util.*
import kotlinx.coroutines.*

fun date(value: Long, format: String) =
    SimpleDateFormat(format, Locale.getDefault()).format(Date(value))

val outer = PaddingValues(start = 21.dp, end = 21.dp, top = 10.dp, bottom = 28.dp)

@Composable
fun Empty(hub: Hub) {
    Column(
        Modifier.fillMaxWidth().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(localCopy("Your spaces"), style = MaterialTheme.typography.headlineMedium)
        Text(localCopy("Create a group or join one with an invitation."), color = Quiet)
        Primary(localCopy("Create space")) { hub.panel("space") }
        OutlinedButton(onClick = { hub.panel("join") }, modifier = Modifier.fillMaxWidth()) {
            Text(localCopy("Join a space"))
        }
    }
}

@Composable
fun Section(title: String, add: () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
        IconButton(onClick = add) {
            Icon(Icons.Outlined.Add, localCopy("Add to") + " " + title, tint = Pearl)
        }
    }
}

@Composable
fun Channel(hub: Hub, r: Obj, selected: Boolean = false) {
    Row(
        Modifier.fillMaxWidth().clickable { hub.openRoom(r.id) }.heightIn(min = 51.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("#", color = Quiet, fontSize = 20.sp)
        Text(
            r.name,
            Modifier.weight(1f).padding(horizontal = 13.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (hub.unread(r) > 0)
            Badge(containerColor = Sky, contentColor = Coal) {
                Text(hub.unread(r).toString())
            }
        if (selected) Icon(Icons.Outlined.Check, localCopy("Current"), tint = Sky)
        else Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = Quiet)
    }
}

@Composable
fun Spaces(hub: Hub) {
    val space = hub.space
    LazyColumn(contentPadding = outer, modifier = Modifier.fillMaxSize()) {
        item {
            Glow(
                170,
                active =
                    hub.tab == Destination.Spaces &&
                        hub.screen.isEmpty() &&
                        !hub.searching &&
                        hub.callTarget == null,
            )
            Text(
                space.name,
                fontSize = 37.sp,
                letterSpacing = (-1).sp,
                lineHeight = 41.sp,
                fontWeight = FontWeight.Medium,
            )
            if (space.text("about").isNotEmpty())
                Text(space.text("about"), Modifier.padding(top = 10.dp), color = Quiet)
            Row(
                Modifier.fillMaxWidth().padding(vertical = 11.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(
                    onClick = { hub.panel("members") },
                    contentPadding = PaddingValues(horizontal = 0.dp),
                ) {
                    Icon(Icons.Outlined.Person, null, tint = Quiet)
                    Text(
                        memberCount(hub.members.size),
                        Modifier.padding(start = 5.dp),
                        color = Snow,
                    )
                }
                Spacer(Modifier.weight(1f))
                if (hub.owner)
                    FilledTonalButton(onClick = { hub.panel("invite") }) {
                        Text(localCopy("Invite"))
                    }
            }
            if (hub.rooms.isNotEmpty())
                Primary(localCopy("Open chat")) { hub.openTab(Destination.Chat) }
            Spacer(Modifier.height(16.dp))
            HorizontalDivider()
            Spacer(Modifier.height(9.dp))
            if (hub.direct)
                Text(localCopy("Direct conversation"), style = MaterialTheme.typography.titleLarge)
            else Section(localCopy("Channels")) { hub.panel("channel") }
        }
        items(hub.rooms, key = { it.id }) { Channel(hub, it) }
        item {
            HorizontalDivider(Modifier.padding(top = 14.dp, bottom = 9.dp))
            Section(localCopy("Coming up")) { hub.panel("plan") }
        }
        val events = hub.events.filter { it.end > System.currentTimeMillis() }.take(2)
        if (events.isEmpty()) item { Text(localCopy("No upcoming events"), color = Quiet) }
        items(events) { EventRow(hub, it) }
        if (hub.files.isNotEmpty()) {
            item {
                HorizontalDivider(Modifier.padding(vertical = 15.dp))
                Text(localCopy("Recent files"), style = MaterialTheme.typography.titleLarge)
            }
            items(hub.files.take(3)) { FileRow(hub, it) }
        }
        item {
            TextButton(onClick = { hub.panel("members") }) {
                Text(localCopy("Members and settings"))
            }
        }
    }
}

@Composable
fun Thumb(hub: Hub, file: Obj, modifier: Modifier) {
    val client = hub.service
    val url = hub.path + "/files/" + file.id + "?preview=1"
    val picture =
        produceState<ImageBitmap?>(null, url, client) {
                if (!file.picture || client == null || file.optLong("size") > 16_777_216L)
                    return@produceState
                value =
                    withContext(Dispatchers.IO) {
                        runCatching {
                            client.request(url).execute().use { r ->
                                val bytes = client.body(r).bytes()
                                val settings =
                                    BitmapFactory.Options().also { it.inJustDecodeBounds = true }
                                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, settings)
                                settings.inJustDecodeBounds = false
                                settings.inSampleSize = 1
                                while (
                                    maxOf(settings.outHeight, settings.outWidth) /
                                        settings.inSampleSize > 1400
                                ) settings.inSampleSize *= 2
                                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, settings)
                                    ?.asImageBitmap()
                            }
                        }
                            .getOrNull()
                    }
            }
            .value
    Box(
        modifier.clip(RoundedCornerShape(13.dp)).background(Panel),
        contentAlignment = Alignment.Center,
    ) {
        if (picture != null)
            Image(
                picture,
                file.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        else Icon(Icons.AutoMirrored.Outlined.List, null, tint = Jade)
    }
}

@Composable
fun FileRow(hub: Hub, f: Obj) {
    val save = LocalSave.current
    Row(
        Modifier.fillMaxWidth().clickable { hub.panel("file", f) }.padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Thumb(hub, f, Modifier.size(58.dp))
        Column(Modifier.weight(1f)) {
            Text(
                f.name,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                Formatter.formatShortFileSize(LocalContext.current, f.optLong("size")),
                fontSize = 13.sp,
                color = Quiet,
            )
        }
        IconButton(onClick = { save(hub.path + "/files/" + f.id, f.name) }) {
            Icon(Icons.Outlined.KeyboardArrowDown, localCopy("Save") + " " + f.name, tint = Jade)
        }
    }
}

@Composable
fun Drive(hub: Hub) {
    var term by rememberSaveable(hub.space.id) { mutableStateOf("") }
    val files = hub.files.filter { it.name.contains(term, true) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = outer) {
        item {
            OutlinedTextField(
                term,
                { term = it },
                Modifier.fillMaxWidth().padding(bottom = 18.dp),
                leadingIcon = { Icon(Icons.Outlined.Search, null) },
                placeholder = { Text(localCopy("Find a file")) },
                singleLine = true,
                shape = RoundedCornerShape(24.dp),
            )
        }
        if (files.isEmpty())
            item {
                Text(
                    if (term.isEmpty()) localCopy("Upload files up to 64 MB each.")
                    else localCopy("No matching files."),
                    color = Quiet,
                )
            }
        items(files, key = { it.id }) {
            FileRow(hub, it)
            HorizontalDivider()
        }
    }
}

@Composable
fun EventRow(hub: Hub, item: Obj) {
    Row(
        Modifier.fillMaxWidth().clickable { hub.panel("event", item) }.padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(
            Modifier.size(55.dp, 62.dp).background(Color(0xFF323B49), RoundedCornerShape(14.dp)),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                date(item.start, "MMM").uppercase(),
                fontWeight = FontWeight.Bold,
                fontSize = 11.sp,
                color = Rose,
            )
            Text(date(item.start, "d"), fontSize = 22.sp)
        }
        Column(Modifier.weight(1f)) {
            Text(
                item.title,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(date(item.start, "EEE · HH:mm"), fontSize = 14.sp, color = Quiet)
            if (item.text("location").isNotBlank())
                Text(
                    item.text("location"),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = 14.sp,
                    color = Quiet,
                )
        }
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = Quiet)
    }
}

@Composable
fun Vote(hub: Hub, event: Obj) {
    val own =
        hub.responses
            .firstOrNull { it.optLong("event") == event.id && it.optLong("user") == hub.me.id }
            ?.text("status")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        listOf(
                "going" to localCopy("Going"),
                "maybe" to localCopy("Maybe"),
                "declined" to localCopy("Can’t go"),
            )
            .forEach { (status, title) ->
                val tint =
                    when (status) {
                        "going" -> Jade
                        "maybe" -> Color(0xFFFFD18B)
                        else -> Rose
                    }
                FilterChip(
                    selected = own == status,
                    border = null,
                    colors =
                        FilterChipDefaults.filterChipColors(
                            containerColor = Panel,
                            labelColor = tint,
                            selectedContainerColor = tint,
                            selectedLabelColor = Coal,
                        ),
                    onClick = {
                        hub.run {
                            hub.client.api(
                                hub.path + "/events/" + event.id + "/rsvp",
                                "POST",
                                json("status" to status),
                            )
                            hub.reload()
                        }
                    },
                    label = { Text(title) },
                    shape = RoundedCornerShape(25.dp),
                    modifier = Modifier.heightIn(min = 44.dp),
                )
            }
    }
}

@Composable
fun Events(hub: Hub) {
    var past by rememberSaveable { mutableStateOf(false) }
    val filtered = hub.events.filter { (it.end < System.currentTimeMillis()) == past }
    val save = LocalSave.current
    LazyColumn(Modifier.fillMaxSize(), contentPadding = outer) {
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                FilterChip(!past, { past = false }, label = { Text(localCopy("Upcoming")) })
                FilterChip(past, { past = true }, label = { Text(localCopy("Past")) })
            }
        }
        if (filtered.isEmpty())
            item {
                Text(
                    localCopy("Nothing planned here yet."),
                    Modifier.padding(vertical = 24.dp),
                    color = Quiet,
                )
            }
        items(if (past) filtered.reversed() else filtered, key = { it.id }) { e ->
            EventRow(hub, e)
            if (!past) Vote(hub, e)
            HorizontalDivider(Modifier.padding(vertical = 15.dp))
        }
        item {
            TextButton(onClick = { save(hub.path + "/calendar.ics", "Events.ics") }) {
                Text(localCopy("Export calendar"))
            }
        }
    }
}
