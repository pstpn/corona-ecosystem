package org.pstpn.corona

import android.graphics.BitmapFactory
import android.text.format.Formatter
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.text.SimpleDateFormat
import java.util.*
import kotlinx.coroutines.*

fun date(value: Long, format: String) =
    SimpleDateFormat(format, Locale.getDefault()).format(Date(value))

val outer =
    PaddingValues(
        start = CoronaStyle.inset,
        end = CoronaStyle.inset,
        top = CoronaStyle.compact,
        bottom = CoronaStyle.inset + CoronaStyle.compact,
    )

@Composable
fun Empty(hub: Hub) {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(CoronaStyle.inset),
        verticalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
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
private fun Section(title: String, action: String, tint: Color, add: () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
            title,
            Modifier.weight(1f).semantics { heading() },
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
        )
        IconButton(onClick = add) { Icon(Icons.Outlined.Add, action, tint = tint) }
    }
}

@Composable
fun Channel(hub: Hub, r: Obj, selected: Boolean = r.id == hub.rid) {
    WorkspaceChoice(
        title = if (hub.direct) hub.space.name else r.name,
        current = selected,
        unread = hub.unread(r),
        accent = Sky,
        onPick = {
            if (selected && hub.tab == Destination.Chat) hub.close()
            else hub.openRoom(r.id)
        },
    ) {
        if (hub.direct) AppSymbol(Destination.Chat)
        else Text("#", color = Sky, style = MaterialTheme.typography.titleLarge)
    }
}

@Composable
private fun SpaceDetails(hub: Hub) {
    val space = hub.space
    val members = hub.members
    Text(
        space.name,
        Modifier.semantics { heading() },
        style = MaterialTheme.typography.headlineLarge,
        fontWeight = FontWeight.SemiBold,
    )
    if (space.text("about").isNotBlank())
        Text(space.text("about"), Modifier.padding(top = CoronaStyle.compact), color = Quiet)
    FlowRow(
        Modifier.fillMaxWidth().padding(top = CoronaStyle.inset),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        if (hub.room != null)
            Button(
                onClick = { hub.openTab(Destination.Chat) },
                shape = RoundedCornerShape(CoronaStyle.radius),
                modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
            ) {
                AppSymbol(Destination.Chat, Coal)
                Spacer(Modifier.width(CoronaStyle.compact))
                Text(localCopy("Open chat"))
            }
        if (hub.owner)
            OutlinedButton(
                onClick = { hub.panel("invite") },
                shape = RoundedCornerShape(CoronaStyle.radius),
                modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
            ) {
                Text(localCopy("Invite"))
            }
    }
    Row(
        Modifier.padding(top = CoronaStyle.compact)
            .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
            .clickable(role = Role.Button) { hub.panel("members") }
            .heightIn(min = CoronaStyle.minimumTarget),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(-6.dp)) {
            members.take(4).forEach {
                Box(Modifier.background(Coal, CircleShape).padding(2.dp)) {
                    Face(it.name, it.id, 28)
                }
            }
        }
        Text(
            memberCount(members.size),
            Modifier.weight(1f, fill = false),
            color = Quiet,
            style = MaterialTheme.typography.bodyMedium,
        )
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = Quiet)
    }
}

@Composable
fun Spaces(hub: Hub) {
    val rooms = hub.rooms
    val recent = hub.files.take(3)
    val events = hub.events.filter { it.end > System.currentTimeMillis() }.take(2)
    LazyColumn(contentPadding = outer, modifier = Modifier.fillMaxSize()) {
        item {
            val active =
                hub.tab == Destination.Spaces &&
                    hub.screen.isEmpty() &&
                    !hub.searching &&
                    hub.callTarget == null
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                if (maxWidth >= 520.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) { SpaceDetails(hub) }
                        Box(Modifier.fillMaxWidth(.33f)) { Glow(178, active) }
                    }
                } else {
                    Column {
                        Glow(128, active)
                        SpaceDetails(hub)
                    }
                }
            }
            HorizontalDivider(Modifier.padding(top = CoronaStyle.gap, bottom = CoronaStyle.compact))
            if (hub.direct)
                Text(
                    localCopy("Direct conversation"),
                    Modifier.padding(vertical = CoronaStyle.compact).semantics { heading() },
                    style = MaterialTheme.typography.titleLarge,
                )
            else
                Section(localCopy("Channels"), localCopy("New channel"), Sky) {
                    hub.panel("channel")
                }
        }
        items(rooms, key = { it.id }) { Channel(hub, it) }
        item {
            HorizontalDivider(Modifier.padding(top = CoronaStyle.inset, bottom = CoronaStyle.compact))
            Section(localCopy("Coming up"), localCopy("Plan event"), Rose) { hub.panel("plan") }
        }
        if (events.isEmpty())
            item {
                Text(
                    localCopy("No upcoming events"),
                    Modifier.padding(vertical = CoronaStyle.compact),
                    color = Quiet,
                )
            }
        items(events) { EventRow(hub, it) }
        if (recent.isNotEmpty()) {
            item {
                HorizontalDivider(Modifier.padding(top = CoronaStyle.inset, bottom = CoronaStyle.compact))
                Row(
                    Modifier.fillMaxWidth()
                        .clickable(role = Role.Button) { hub.openTab(Destination.Drive) }
                        .heightIn(min = CoronaStyle.minimumTarget),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
                ) {
                    Text(
                        localCopy("Recent files"),
                        Modifier.weight(1f).semantics { heading() },
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(localCopy("Drive"), color = Jade, style = MaterialTheme.typography.labelLarge)
                    Icon(Icons.AutoMirrored.Outlined.ArrowForward, null, tint = Jade)
                }
            }
            items(recent) { FileRow(hub, it) }
        }
        item {
            TextButton(onClick = { hub.panel("members") }) {
                Text(localCopy("Members and settings"))
            }
        }
    }
}

// A gallery can expose many original files at once. Bound concurrent downloads
// and decode each bitmap close to its display size.
private val previews = Dispatchers.IO.limitedParallelism(3)

@Composable
fun Thumb(
    hub: Hub,
    file: Obj,
    modifier: Modifier,
    maxEdge: Int = 1400,
    scale: ContentScale = ContentScale.Crop,
) {
    val client = hub.service
    val url = hub.path + "/files/" + file.id + "?preview=1"
    val picture =
        produceState<ImageBitmap?>(null, url, client, maxEdge) {
                value = null
                if (!file.picture || client == null || file.optLong("size") > 16_777_216L)
                    return@produceState
                value =
                    withContext(previews) {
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
                                        settings.inSampleSize > maxEdge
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
        modifier.clip(RoundedCornerShape(CoronaStyle.radiusSmall)).background(Panel),
        contentAlignment = Alignment.Center,
    ) {
        if (picture != null)
            Image(
                picture,
                file.name,
                contentScale = scale,
                modifier = Modifier.fillMaxSize(),
            )
        else FileSymbol(file.picture)
    }
}

@Composable
private fun FileSymbol(photo: Boolean) {
    Canvas(Modifier.size(24.dp)) {
        val unit = size.width / 24
        val stroke = Stroke(width = 1.8f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val outline = Path()
        fun move(x: Int, y: Int) = outline.moveTo(x * unit, y * unit)
        fun line(x: Int, y: Int) = outline.lineTo(x * unit, y * unit)
        if (photo) {
            drawRoundRect(
                Jade,
                Offset(2 * unit, 4 * unit),
                androidx.compose.ui.geometry.Size(20 * unit, 16 * unit),
                androidx.compose.ui.geometry.CornerRadius(3 * unit),
                style = stroke,
            )
            drawCircle(Jade, 1.6f * unit, Offset(8 * unit, 9 * unit))
            move(4, 18)
            line(9, 13)
            line(12, 16)
            line(17, 10)
            line(22, 15)
        } else {
            move(5, 2)
            line(14, 2)
            line(20, 8)
            line(20, 22)
            line(5, 22)
            outline.close()
            move(14, 2)
            line(14, 8)
            line(20, 8)
            move(9, 13)
            line(16, 13)
            move(9, 17)
            line(14, 17)
        }
        drawPath(outline, Jade, style = stroke)
    }
}

@Composable
fun FileRow(hub: Hub, f: Obj, gallery: Boolean = false) {
    val save = LocalSave.current
    val focus = LocalFocusManager.current
    val open =
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
            .clickable(
                role = Role.Button,
                onClickLabel = if (f.picture) localCopy("View photo") else null,
            ) {
                focus.clearFocus()
                hub.panel("file", f)
            }
    if (gallery) {
        Column(open, verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
            Thumb(
                hub,
                f,
                Modifier.fillMaxWidth().aspectRatio(1.25f).clearAndSetSemantics {},
                maxEdge = 640,
            )
            Text(
                f.name,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
        }
        return
    }
    Row(
        open.padding(vertical = CoronaStyle.gap),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Thumb(hub, f, Modifier.size(52.dp).clearAndSetSemantics {}, maxEdge = 224)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                f.name,
                style = MaterialTheme.typography.titleMedium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            val bytes = Formatter.formatShortFileSize(LocalContext.current, f.optLong("size"))
            val created = f.optLong("created")
            Text(
                if (created > 0) bytes + " · " + date(created, "d MMM") else bytes,
                style = MaterialTheme.typography.bodySmall,
                color = Quiet,
            )
        }
        IconButton(
            onClick = {
                focus.clearFocus()
                save(hub.path + "/files/" + f.id, f.name)
            },
            enabled = !hub.busy,
            modifier = Modifier.semantics { contentDescription = localCopy("Save") + " " + f.name },
        ) {
            val tint = if (hub.busy) Quiet else Jade
            Canvas(Modifier.size(24.dp)) {
                val unit = size.width / 24
                fun line(x: Int, y: Int, u: Int, v: Int) =
                    drawLine(
                        tint,
                        Offset(x * unit, y * unit),
                        Offset(u * unit, v * unit),
                        1.8f * unit,
                        StrokeCap.Round,
                    )
                line(12, 3, 12, 15)
                line(7, 10, 12, 15)
                line(12, 15, 17, 10)
                line(4, 17, 4, 20)
                line(4, 20, 20, 20)
                line(20, 20, 20, 17)
            }
        }
    }
}

private enum class FileFilter(val label: String) {
    All("All files"),
    Photos("Photos"),
    Videos("Videos"),
}

@Composable
private fun FileFilters(selected: FileFilter, choose: (FileFilter) -> Unit) {
    Row(
        Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        for (filter in FileFilter.entries) {
            val active = selected == filter
            FilterChip(
                selected = active,
                onClick = { choose(filter) },
                label = { Text(localCopy(filter.label)) },
                leadingIcon =
                    if (active) {
                        { Icon(Icons.Outlined.Check, null, Modifier.size(18.dp), tint = Jade) }
                    } else null,
                colors =
                    FilterChipDefaults.filterChipColors(
                        selectedContainerColor = Jade.copy(.15f),
                        selectedLabelColor = Jade,
                    ),
                shape = RoundedCornerShape(CoronaStyle.radiusSmall),
            )
        }
    }
}

@Composable
fun Drive(hub: Hub) {
    var term by rememberSaveable(hub.space.id) { mutableStateOf("") }
    var category by rememberSaveable(hub.space.id) { mutableStateOf(FileFilter.All) }
    val query = term.trim()
    val files =
        remember(hub.snapshot, query, category) {
            hub.files.filter {
                it.name.contains(query, ignoreCase = true) &&
                    when (category) {
                        FileFilter.All -> true
                        FileFilter.Photos -> it.picture
                        FileFilter.Videos -> it.text("mime").startsWith("video/")
                    }
            }
        }
    val grid = rememberLazyGridState()
    val focus = LocalFocusManager.current
    val gallery = category == FileFilter.Photos && LocalDensity.current.fontScale <= 1.3f
    fun choose(next: FileFilter) {
        focus.clearFocus()
        category = next
        grid.requestScrollToItem(0)
    }
    BoxWithConstraints(Modifier.fillMaxSize().padding(horizontal = CoronaStyle.inset)) {
        val inline = maxWidth >= 600.dp && maxHeight < 260.dp && LocalDensity.current.fontScale <= 1.3f
        Column(Modifier.fillMaxSize()) {
            Row(
                Modifier.fillMaxWidth().padding(vertical = CoronaStyle.compact),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
            ) {
                WorkspaceSearch(
                    hint = localCopy("Find a file"),
                    query = term,
                    onChange = {
                        term = it
                        grid.requestScrollToItem(0)
                    },
                    modifier = Modifier.weight(1f),
                )
                if (inline) FileFilters(category, ::choose)
            }
            if (!inline) FileFilters(category, ::choose)
            if (files.isEmpty()) {
                Column(
                    Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                        .padding(vertical = CoronaStyle.inset),
                    verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        when {
                            query.isNotEmpty() -> localCopy("No matching files.")
                            category == FileFilter.Photos -> localCopy("No photos yet")
                            category == FileFilter.Videos -> localCopy("No videos yet")
                            else -> localCopy("Upload files up to 64 MB each.")
                        },
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = Quiet,
                    )
                    if (category != FileFilter.All || term.isNotEmpty())
                        TextButton(onClick = {
                            term = ""
                            choose(FileFilter.All)
                        }) {
                            Text(localCopy("Reset filters"))
                        }
                }
            } else {
                LazyVerticalGrid(
                    columns = if (gallery) GridCells.Adaptive(132.dp) else GridCells.Fixed(1),
                    state = grid,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding =
                        PaddingValues(top = CoronaStyle.compact, bottom = CoronaStyle.inset),
                    horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
                    verticalArrangement =
                        Arrangement.spacedBy(if (gallery) CoronaStyle.inset else 0.dp),
                ) {
                    items(files, key = { it.id }) { file ->
                        Column {
                            FileRow(hub, file, gallery)
                            if (!gallery && file.id != files.last().id)
                                HorizontalDivider(Modifier.padding(start = 52.dp + CoronaStyle.gap))
                        }
                    }
                }
            }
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
