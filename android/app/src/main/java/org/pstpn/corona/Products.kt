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
import androidx.compose.material.icons.automirrored.outlined.Send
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
fun Empty(h: Hub) {
    Column(
        Modifier.fillMaxWidth().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(localCopy("Your spaces"), style = MaterialTheme.typography.headlineMedium)
        Text(localCopy("Create a group or join one with an invitation."), color = Quiet)
        Primary(localCopy("Create space")) { h.panel("space") }
        OutlinedButton(onClick = { h.panel("join") }, modifier = Modifier.fillMaxWidth()) {
            Text(localCopy("Join a space"))
        }
    }
}

@Composable
fun Section(title: String, add: () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
        IconButton(onClick = add) { Icon(Icons.Outlined.Add, localCopy("Add to") + " " + title, tint = Pearl) }
    }
}

@Composable
fun Channel(h: Hub, r: Obj) {
    Row(
        Modifier.fillMaxWidth().clickable { h.openRoom(r.id) }.heightIn(min = 51.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("#", color = Quiet, fontSize = 20.sp)
        Text(
            r.name,
            Modifier.weight(1f).padding(horizontal = 13.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (r.optInt("unread") > 0)
            Badge(containerColor = Sky, contentColor = Coal) {
                Text(r.optInt("unread").toString())
            }
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = Quiet)
    }
}

@Composable
fun Spaces(h: Hub) {
    val space = h.space
    LazyColumn(contentPadding = outer, modifier = Modifier.fillMaxSize()) {
        item {
            Glow(170, active = h.tab == 0 && h.screen.isEmpty() && !h.searching && h.callTarget == null)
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
                    onClick = { h.panel("members") },
                    contentPadding = PaddingValues(horizontal = 0.dp),
                ) {
                    Icon(Icons.Outlined.Person, null, tint = Quiet)
                    Text(
                        memberCount(h.members.size),
                        Modifier.padding(start = 5.dp),
                        color = Snow,
                    )
                }
                Spacer(Modifier.weight(1f))
                if (h.owner) FilledTonalButton(onClick = { h.panel("invite") }) { Text(localCopy("Invite")) }
            }
            if(h.rooms.isNotEmpty()) Primary(localCopy("Open chat")) { h.openTab(1) }
            Spacer(Modifier.height(16.dp))
            HorizontalDivider()
            Spacer(Modifier.height(9.dp))
            if (h.direct) Text(localCopy("Direct conversation"), style = MaterialTheme.typography.titleLarge)
            else Section(localCopy("Channels")) { h.panel("channel") }
        }
        items(h.rooms, key = { it.id }) { Channel(h, it) }
        item {
            HorizontalDivider(Modifier.padding(top = 14.dp, bottom = 9.dp))
            Section(localCopy("Coming up")) { h.panel("plan") }
        }
        val events = h.events.filter { it.end > System.currentTimeMillis() }.take(2)
        if (events.isEmpty()) item { Text(localCopy("No upcoming events"), color = Quiet) }
        items(events) { EventRow(h, it) }
        if (h.files.isNotEmpty()) {
            item {
                HorizontalDivider(Modifier.padding(vertical = 15.dp))
                Text(localCopy("Recent files"), style = MaterialTheme.typography.titleLarge)
            }
            items(h.files.take(3)) { FileRow(h, it) }
        }
        item { TextButton(onClick = { h.panel("members") }) { Text(localCopy("Members and settings")) } }
    }
}

@Composable
fun Thumb(h: Hub, file: Obj, modifier: Modifier) {
    val client = h.service
    val url = h.path + "/files/" + file.id + "?preview=1"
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
fun FileRow(h: Hub, f: Obj) {
    val save = LocalSave.current
    Row(
        Modifier.fillMaxWidth().clickable { h.panel("file", f) }.padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Thumb(h, f, Modifier.size(58.dp))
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
        IconButton(onClick = { save(h.path + "/files/" + f.id, f.name) }) {
            Icon(Icons.Outlined.KeyboardArrowDown, localCopy("Save") + " " + f.name, tint = Jade)
        }
    }
}

@Composable
fun Drive(h: Hub) {
    var term by rememberSaveable(h.space.id) { mutableStateOf("") }
    val files = h.files.filter { it.name.contains(term, true) }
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
                    if (term.isEmpty()) localCopy("Upload files up to 64 MB each.") else localCopy("No matching files."),
                    color = Quiet,
                )
            }
        items(files, key = { it.id }) {
            FileRow(h, it)
            HorizontalDivider()
        }
    }
}

@Composable
fun EventRow(h: Hub, item: Obj) {
    Row(
        Modifier.fillMaxWidth().clickable { h.panel("event", item) }.padding(vertical = 12.dp),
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
fun Vote(h: Hub, event: Obj) {
    val own =
        h.responses
            .firstOrNull { it.optLong("event") == event.id && it.optLong("user") == h.me.id }
            ?.text("status")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        listOf("going" to localCopy("Going"), "maybe" to localCopy("Maybe"), "declined" to localCopy("Can’t go")).forEach {
            (status, title) ->
            val tint = when (status) {
                "going" -> Jade
                "maybe" -> Color(0xFFFFD18B)
                else -> Rose
            }
            FilterChip(
                selected = own == status,
                border = null,
                colors = FilterChipDefaults.filterChipColors(
                    containerColor = Panel,
                    labelColor = tint,
                    selectedContainerColor = tint,
                    selectedLabelColor = Coal,
                ),
                onClick = {
                    h.run {
                        h.client.api(
                            h.path + "/events/" + event.id + "/rsvp",
                            "POST",
                            json("status" to status),
                        )
                        h.reload()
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
fun Events(h: Hub) {
    var past by rememberSaveable { mutableStateOf(false) }
    val filtered = h.events.filter { (it.end < System.currentTimeMillis()) == past }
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
                Text(localCopy("Nothing planned here yet."), Modifier.padding(vertical = 24.dp), color = Quiet)
            }
        items(if (past) filtered.reversed() else filtered, key = { it.id }) { e ->
            EventRow(h, e)
            if (!past) Vote(h, e)
            HorizontalDivider(Modifier.padding(vertical = 15.dp))
        }
        item {
            TextButton(onClick = { save(h.path + "/calendar.ics", "Events.ics") }) {
                Text(localCopy("Export calendar"))
            }
        }
    }
}

@Composable
fun Chat(h: Hub) {
    val channel = h.channel
    val pick = LocalUpload.current
    var text by rememberSaveable(channel) { mutableStateOf("") }
    var sending by remember(channel) { mutableStateOf(false) }
    var delayed by remember(channel) { mutableStateOf(false) }
    var retry by remember(channel) { mutableStateOf<Triple<String, Long, String>?>(null) }
    LaunchedEffect(channel, sending) {
        delayed = false
        if (sending) {
            delay(210)
            delayed = true
        }
    }
    val list = rememberLazyListState()
    val scroll = rememberCoroutineScope()
    var pending by remember(channel) { mutableStateOf(false) }
    val threshold = with(androidx.compose.ui.platform.LocalDensity.current) { 64.dp.roundToPx() }
    val nearby by
        remember(list, threshold) {
            derivedStateOf {
                list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset < threshold
            }
        }
    val keyboard = WindowInsets.ime.getBottom(androidx.compose.ui.platform.LocalDensity.current) > 0
    var following by remember(channel) { mutableStateOf(true) }
    val newest = h.chats.lastOrNull()?.id
    LaunchedEffect(h.locate, channel) {
        val id = h.locate
        if (id <= 0L) return@LaunchedEffect
        delay(300)
        if (h.chats.none { it.id == id }) {
            val result =
                try {
                    h.client.api("$channel/messages?before=" + (id + 1))
                } catch (e: Exception) {
                    h.issue(e)
                    h.locate = 0
                    return@LaunchedEffect
                }
            if (h.channel != channel) return@LaunchedEffect
            h.chats = result.list("messages")
            h.older = result.optBoolean("more")
        }
        val index = h.chats.reversed().indexOfFirst { it.id == id }
        if (index >= 0) {
            following = false
            list.scrollToItem(index)
            pending = true
        }
        h.locate = 0
    }
    LaunchedEffect(channel) {
        list.scrollToItem(0)
        // When an arrival changes the item indices, retain the reader's prior position.
        snapshotFlow { list.isScrollInProgress to nearby }
            .collect { (moving, atEnd) ->
                if (moving || atEnd) following = atEnd
            }
    }
    LaunchedEffect(channel, newest, keyboard) {
        if (following || sending) list.scrollToItem(0) else if (newest != null) pending = true
    }
    LaunchedEffect(channel, newest) {
        if (newest == null) return@LaunchedEffect
        snapshotFlow {
            list.layoutInfo.visibleItemsInfo.any { it.key == newest } &&
                list.firstVisibleItemIndex == 0 &&
                list.firstVisibleItemScrollOffset < 30
        }
            .collect { visible ->
                if (visible && h.channel == channel && h.tab == 1) {
                    pending = false
                    following = true
                    runCatching { h.client.api("$channel/read", "POST", json("last" to newest)) }
                }
            }
    }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            state = list,
            reverseLayout = true,
            contentPadding = PaddingValues(horizontal = 17.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(19.dp),
        ) {
            items(h.chats.reversed(), key = { it.id }) { Post(h, it) }
            if (h.chats.isEmpty()) item { Text(localCopy("Start the conversation"), color = Quiet) }
            if (h.older)
                item {
                    TextButton(onClick = { h.run { h.refresh(before = true) } }) {
                        Text(localCopy("Earlier messages"))
                    }
                }
        }
        if (pending)
            TextButton(
                onClick = {
                    scroll.launch {
                        following = true
                        try {
                            h.refresh()
                        } catch (e: Exception) {
                            h.issue(e)
                        }
                        list.scrollToItem(0)
                    }
                },
                modifier = Modifier.align(Alignment.CenterHorizontally),
            ) {
                Text(localCopy("New messages"))
            }
        if (h.paused) Text(localCopy("Conversation paused"), Modifier.padding(15.dp), color = Quiet)
        h.reply?.let { msg ->
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.width(3.dp).height(34.dp).background(Sky, RoundedCornerShape(2.dp)))
                Column(Modifier.weight(1f).padding(start = 11.dp)) {
                    Text(localCopy("Reply to") + " " + msg.name, maxLines = 1, color = Sky,
                        style = MaterialTheme.typography.labelMedium, overflow = TextOverflow.Ellipsis)
                    Text(msg.text("text").ifBlank { localCopy("Attachment") }, maxLines = 1,
                        color = Quiet, style = MaterialTheme.typography.bodyMedium, overflow = TextOverflow.Ellipsis)
                }
                IconButton(onClick = { h.reply = null }) {
                    Icon(Icons.Outlined.Close, localCopy("Cancel reply"))
                }
            }
        }
        Row(
            Modifier.padding(10.dp).fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = pick, enabled = !h.paused) {
                Icon(Icons.Outlined.Add, localCopy("Attach file"), tint = Sky)
            }
            OutlinedTextField(
                text,
                { if (it.length <= 8000) text = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text(localCopy("Message")) },
                enabled = !h.paused,
                maxLines = 5,
                shape = RoundedCornerShape(21.dp),
            )
            Spacer(Modifier.width(6.dp))
            FilledIconButton(
                enabled = !sending && !h.paused && text.isNotBlank(),
                onClick = {
                    val sent = text
                    val reply = h.reply?.id ?: 0L
                    val key = retry?.takeIf { it.first == sent && it.second == reply }?.third
                        ?: UUID.randomUUID().toString()
                    retry = Triple(sent, reply, key)
                    sending = true
                    h.run {
                        try {
                            h.client.api(
                                "$channel/messages",
                                "POST",
                                json(
                                    "text" to sent,
                                    "client" to key,
                                    "reply" to reply,
                                ),
                            )
                            retry = null
                            if (channel == h.channel) {
                                if (sent == text) text = ""
                                if ((h.reply?.id ?: 0L) == reply) h.reply = null
                                h.refresh(incremental = true)
                                list.scrollToItem(0)
                            }
                        } finally {
                            sending = false
                        }
                    }
                },
            ) {
                if (delayed && sending) {
                    CircularProgressIndicator(modifier = Modifier.size(19.dp), strokeWidth = 2.dp, color = Sky)
                } else Icon(Icons.AutoMirrored.Outlined.Send, localCopy("Send message"))
            }
        }
    }
}

@Composable
fun Post(h: Hub, m: Obj) {
    Row(
        Modifier.fillMaxWidth().clickable { h.panel("post", m) },
        horizontalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        Face(m.name, m.optLong("user"), 34)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    m.name,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Spacer(Modifier.width(10.dp))
                Text(date(m.optLong("created"), "HH:mm"), color = Quiet, fontSize = 12.sp)
            }
            if (m.text("replyName").isNotEmpty())
                Text(
                    "↩ " + m.text("replyName") + " · " + m.text("replyText"),
                    fontSize = 12.sp,
                    color = Quiet,
                    maxLines = 2,
                )
            if (m.text("text").isNotEmpty())
                Text(m.text("text"), fontSize = 15.sp, lineHeight = 21.sp)
            h.files
                .find { it.id == m.optLong("file") }
                ?.let { file ->
                    if (file.picture)
                        Thumb(
                            h,
                            file,
                            Modifier.fillMaxWidth().aspectRatio(1.77f).clickable {
                                h.panel("file", file)
                            },
                        )
                    else FileRow(h, file)
                }
            h.events.find { it.id == m.optLong("event") }?.let { EventRow(h, it) }
            if (m.list("reactions").isNotEmpty())
                Text(
                    m.list("reactions").take(14).joinToString(" ") { it.text("emoji") },
                    fontSize = 13.sp,
                )
        }
    }
}
