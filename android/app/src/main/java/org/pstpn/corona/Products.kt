package org.pstpn.corona

import android.app.DatePickerDialog
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.os.Build
import android.text.format.Formatter
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.nio.ByteBuffer
import java.text.SimpleDateFormat
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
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
            if (selected && hub.tab == Destination.Chat) hub.close() else hub.openRoom(r.id)
        },
    ) {
        if (hub.direct) AppSymbol(Destination.Chat)
        else Text("#", color = Sky, style = MaterialTheme.typography.titleLarge)
    }
}

@Composable
private fun SpaceDetails(hub: Hub, active: Boolean) {
    val about = if (hub.direct) localCopy("Direct conversation") else hub.space.text("about")
    val members = hub.members
    if (about.isNotBlank() && LocalDensity.current.fontScale >= 1.3f) {
        Glow(88, active)
        Text(about, style = MaterialTheme.typography.bodyLarge, color = Snow)
    } else if (about.isNotBlank()) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        ) {
            Text(
                about,
                Modifier.weight(1f),
                style = MaterialTheme.typography.bodyLarge,
                color = Snow,
            )
            Box(Modifier.fillMaxWidth(.39f)) { Glow(120, active) }
        }
    } else Glow(108, active)
    FlowRow(
        Modifier.fillMaxWidth().padding(top = CoronaStyle.gap),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        if (hub.room != null)
            Button(
                onClick = { hub.openTab(Destination.Chat) },
                contentPadding = PaddingValues(horizontal = CoronaStyle.gap),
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
                contentPadding = PaddingValues(horizontal = CoronaStyle.gap),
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
internal fun Spaces(hub: Hub, place: WorkspacePlace) {
    val compact = compactList()
    val rooms = hub.rooms
    val recent = hub.files.take(3)
    val audio = LocalVoiceNotes.current.audio
    val events = hub.events.filter { it.end > System.currentTimeMillis() }.take(2)
    LazyColumn(state = place.overview, contentPadding = outer, modifier = Modifier.fillMaxSize()) {
        item(key = "overview", contentType = "overview") {
            val active =
                hub.tab == Destination.Spaces &&
                    hub.screen.isEmpty() &&
                    !hub.searching &&
                    hub.callTarget == null
            SpaceDetails(hub, active)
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
        items(rooms, key = { it.id }, contentType = { "channel" }) { Channel(hub, it) }
        item(key = "upcoming", contentType = "heading") {
            HorizontalDivider(
                Modifier.padding(top = CoronaStyle.inset, bottom = CoronaStyle.compact)
            )
            Section(localCopy("Coming up"), localCopy("Plan event"), Rose) { hub.panel("plan") }
        }
        if (events.isEmpty())
            item(key = "emptyEvents", contentType = "notice") {
                Text(
                    localCopy("No upcoming events"),
                    Modifier.padding(vertical = CoronaStyle.compact),
                    color = Quiet,
                )
            }
        items(events, key = { "event-${it.id}" }, contentType = { "event" }) {
            EventRow(hub, it, compact)
        }
        if (recent.isNotEmpty()) {
            item(key = "recent", contentType = "heading") {
                HorizontalDivider(
                    Modifier.padding(top = CoronaStyle.inset, bottom = CoronaStyle.compact)
                )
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
                    Text(
                        localCopy("Drive"),
                        color = Jade,
                        style = MaterialTheme.typography.labelLarge,
                    )
                    Icon(Icons.AutoMirrored.Outlined.ArrowForward, null, tint = Jade)
                }
            }
            items(recent, key = { "file-${it.id}" }, contentType = { it.fileRowType() }) {
                FileRow(hub, it, audio)
            }
        }
        item(key = "members", contentType = "members") {
            TextButton(onClick = { hub.panel("members") }) {
                Text(localCopy("Members and settings"))
            }
        }
    }
}

// A gallery can expose many original files at once. Bound concurrent downloads
// and decode each bitmap close to its display size.
private val previews = Dispatchers.IO.limitedParallelism(3)

internal const val maxPhotoBytes = 16_777_216L

internal suspend fun Service.loadPhoto(path: String, edge: Int): ImageBitmap? =
    withContext(previews) {
        try {
            val bytes = request(path).execute().use { response -> body(response).bytes() }
            ensureActive()
            if (Build.VERSION.SDK_INT >= 28) {
                val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
                ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                        val width = info.size.width
                        val height = info.size.height
                        val longest = maxOf(width, height)
                        if (longest > edge)
                            decoder.setTargetSize(
                                (width.toLong() * edge / longest).toInt().coerceAtLeast(1),
                                (height.toLong() * edge / longest).toInt().coerceAtLeast(1),
                            )
                    }
                    .asImageBitmap()
            } else {
                val settings = BitmapFactory.Options().also { it.inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, settings)
                settings.inJustDecodeBounds = false
                settings.inSampleSize = 1
                while (
                    maxOf(settings.outHeight, settings.outWidth) / settings.inSampleSize > edge
                ) settings.inSampleSize *= 2
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, settings)?.asImageBitmap()
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
    }

@Composable
internal fun Thumb(
    hub: Hub,
    file: Obj,
    modifier: Modifier,
    maxEdge: Int = 1400,
    scale: ContentScale = ContentScale.Crop,
    anchor: PhotoAnchor? = null,
) {
    val client = hub.service
    val url = hub.path + "/files/" + file.id + "?preview=1"
    val cache = LocalPhotos.current.cache
    val sample = remember(cache, url) { cache[url] }
    val picture =
        key(url, client) {
            produceState(sample?.bitmap, maxEdge) {
                    if (!file.picture || client == null || file.optLong("size") > maxPhotoBytes)
                        return@produceState
                    if (sample != null && sample.edge >= maxEdge) return@produceState
                    val bitmap = client.loadPhoto(url, maxEdge) ?: return@produceState
                    if ((cache[url]?.edge ?: 0) < maxEdge)
                        cache.put(url, PhotoPresentation.Sample(bitmap, maxEdge))
                    value = bitmap
                }
                .value
        }
    if (anchor != null) SideEffect(anchor, picture) { anchor.preview = picture }
    Box(
        modifier
            .then(if (anchor != null) Modifier.onPlaced { anchor.coordinates = it } else Modifier)
            .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
            .background(Panel),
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
internal fun FileSymbol(photo: Boolean) {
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
private fun FileRow(hub: Hub, f: Obj, audio: RecordingPlayer, gallery: Boolean = false) {
    if (audioAttachment(f.text("mime"), f.name)) {
        RecordingFileRow(hub, f, audio)
        return
    }
    val save = LocalSave.current
    val focus = LocalFocusManager.current
    val photos = LocalPhotos.current
    val anchor = if (f.picture) remember(f.id) { PhotoAnchor() } else null
    val open =
        Modifier.fillMaxWidth().clip(RoundedCornerShape(CoronaStyle.radiusSmall)).clickable(
            role = Role.Button,
            onClickLabel = if (f.picture) localCopy("View photo") else null,
        ) {
            focus.clearFocus()
            photos.source = anchor
            hub.panel("file", f)
        }
    if (gallery) {
        Column(open, verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
            Thumb(
                hub,
                f,
                Modifier.fillMaxWidth().aspectRatio(1.25f).clearAndSetSemantics {},
                maxEdge = 640,
                anchor = anchor,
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
        Thumb(hub, f, Modifier.size(52.dp).clearAndSetSemantics {}, maxEdge = 224, anchor = anchor)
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
            modifier = Modifier.pressRays(Jade, !hub.busy)
                .semantics { contentDescription = localCopy("Save") + " " + f.name },
        ) {
            SaveFileSymbol(if (hub.busy) Quiet else Jade)
        }
    }
}

private fun Obj.fileRowType() = if (audioAttachment(text("mime"), name)) "recording" else "file"

@Composable
internal fun SaveFileSymbol(tint: Color) {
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

@Composable
internal fun compactList(): Boolean {
    val density = LocalDensity.current
    val width = LocalWindowInfo.current.containerSize.width
    return with(density) { width.toDp() / fontScale < 360.dp }
}

@Composable
private fun FilterMenu(options: List<String>, index: Int, choose: (Int) -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Box {
        TextButton(
            onClick = { menu = true },
            modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
        ) {
            Text(options[index], Modifier.weight(1f, fill = false))
            Icon(Icons.Outlined.ArrowDropDown, null)
        }
        DropdownMenu(
            expanded = menu,
            onDismissRequest = { menu = false },
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            shape = RoundedCornerShape(CoronaStyle.radius),
        ) {
            options.forEachIndexed { id, title ->
                DropdownMenuItem(
                    text = { Text(title) },
                    trailingIcon = {
                        if (id == index) Icon(Icons.Outlined.Check, localCopy("Current"))
                    },
                    modifier = Modifier.semantics { selected = id == index },
                    onClick = {
                        menu = false
                        choose(id)
                    },
                )
            }
        }
    }
}

@Composable
private fun FileFilters(selected: FileFilter, choose: (FileFilter) -> Unit) {
    if (compactList()) {
        FilterMenu(FileFilter.entries.map { localCopy(it.label) }, selected.ordinal) {
            choose(FileFilter.entries[it])
        }
        return
    }
    Row(
        Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        for (filter in FileFilter.entries) {
            val active = selected == filter
            FilterChip(
                selected = active,
                onClick = { choose(filter) },
                modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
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
internal fun Drive(hub: Hub, place: WorkspacePlace) {
    val term = place.fileQuery
    val category = place.fileFilter
    val query = term.trim()
    val files =
        remember(hub.snapshot, query, category) {
            hub.files.filter {
                it.name.contains(query, ignoreCase = true) &&
                    when (category) {
                        FileFilter.All -> true
                        FileFilter.Photos -> it.picture
                        FileFilter.Videos -> videoInLibrary(it.text("mime"), it.name)
                    }
            }
        }
    val grid = place.files
    val audio = LocalVoiceNotes.current.audio
    val focus = LocalFocusManager.current
    val gallery = category == FileFilter.Photos && LocalDensity.current.fontScale <= 1.3f
    fun choose(next: FileFilter) {
        focus.clearFocus()
        place.fileFilter = next
        grid.requestScrollToItem(0)
    }
    BoxWithConstraints(Modifier.fillMaxSize().padding(horizontal = CoronaStyle.inset)) {
        val inline =
            maxWidth >= 600.dp && maxHeight < 260.dp && LocalDensity.current.fontScale <= 1.3f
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
                        place.fileQuery = it
                        grid.requestScrollToItem(0)
                    },
                    modifier = Modifier.weight(1f),
                )
                if (inline) FileFilters(category, ::choose)
            }
            if (!inline) FileFilters(category, ::choose)
            if (files.isEmpty()) {
                Column(
                    Modifier.fillMaxWidth()
                        .verticalScroll(rememberScrollState())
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
                        TextButton(
                            onClick = {
                                focus.clearFocus()
                                place.resetFiles()
                                place.returnToTop(Destination.Drive)
                            }
                        ) {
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
                    items(
                        files,
                        key = { it.id },
                        contentType = { if (gallery) "photo" else it.fileRowType() },
                    ) { file ->
                        Column {
                            FileRow(hub, file, audio, gallery)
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
internal fun EventRow(hub: Hub, item: Obj, compact: Boolean) {
    val start = item.start
    val dateLabel =
        remember(start, compact) {
            date(start, if (compact) "EEE, d MMM · HH:mm" else "EEE · HH:mm")
        }
    Row(
        Modifier.fillMaxWidth()
            .clickable(role = Role.Button) { hub.panel("event", item) }
            .heightIn(min = CoronaStyle.minimumTarget)
            .padding(vertical = CoronaStyle.gap),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!compact)
            Column(
                Modifier.sizeIn(minWidth = 56.dp, minHeight = 62.dp)
                    .background(Panel, RoundedCornerShape(CoronaStyle.radius))
                    .padding(horizontal = CoronaStyle.compact, vertical = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text(
                    remember(item.start) { date(item.start, "MMM").uppercase() },
                    fontWeight = FontWeight.Bold,
                    style = MaterialTheme.typography.labelMedium,
                    color = Rose,
                )
                Text(
                    remember(item.start) { date(item.start, "d") },
                    style = MaterialTheme.typography.titleLarge.copy(fontFeatureSettings = "tnum"),
                )
            }
        Column(Modifier.weight(1f)) {
            Text(
                item.title,
                fontWeight = FontWeight.SemiBold,
                maxLines = if (compact) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                dateLabel,
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = if (compact) Rose else Quiet,
            )
            if (item.text("location").isNotBlank())
                Text(
                    item.text("location"),
                    maxLines = if (compact) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                    color = Quiet,
                )
        }
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = Quiet)
    }
}

@Composable
fun Vote(hub: Hub, event: Obj) {
    val space = hub.space.id
    val pending = hub.votes.pending(space, event.id)
    val own = hub.responses
        .firstOrNull { it.optLong("event") == event.id && it.optLong("user") == hub.me.id }
        ?.text("status")
    val enabled = hub.online && !hub.paused && hub.navigation.pending == null
    val motion = hub.foreground && interactionMotion()
    // Animate the confirmed change only. A reload, a pending write and
    // opening the event sheet must not replay a mark that is already there.
    var previous by remember(space, event.id) { mutableStateOf(own) }
    val progress = remember(space, event.id, own) {
        Animatable(if (motion && own != null && previous != own) 0f else 1f)
    }
    SideEffect(own) { previous = own }
    LaunchedEffect(progress, motion) {
        if (!motion) progress.snapTo(1f)
        else if (progress.value < 1f) progress.animateTo(1f, tween(234, easing = chatEase))
    }
    val choices = listOf(
        "going" to localCopy("Going"),
        "maybe" to localCopy("Maybe"),
        "declined" to localCopy("Can’t go"),
    )
    FlowRow(
        Modifier.selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        for ((status, title) in choices) {
            val chosen = own == status
            val color = when {
                !enabled -> Quiet.copy(alpha = .65f)
                chosen -> Color(0xFFB6F1D8)
                else -> Color(0xFFCAD2DF)
            }
            Row(
                Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
                    .selectable(
                        selected = chosen, enabled = enabled, role = Role.RadioButton,
                        onClick = { if (!chosen || pending != null) hub.vote(space, event, status) },
                    )
                    .semantics { if (pending == status) stateDescription = localCopy("Loading…") }
                    .padding(horizontal = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(16.dp)) {
                    if (chosen) VoteMark(color) { progress.value }
                    else if (pending == status)
                        CircularProgressIndicator(Modifier.size(16.dp), color = color, strokeWidth = 1.5.dp)
                }
                Text(
                    title, color = color, style = MaterialTheme.typography.labelLarge,
                    fontWeight = if (chosen) FontWeight.Bold else FontWeight.Medium,
                )
            }
        }
    }
}

@Composable
private fun VoteMark(color: Color, progress: () -> Float) {
    Spacer(
        Modifier.fillMaxSize().drawWithCache {
            val unit = size.width / 24f
            val mark = Path().apply {
                moveTo(4.5f * unit, 12f * unit)
                lineTo(9.5f * unit, 17f * unit)
                lineTo(19.5f * unit, 6.5f * unit)
            }
            val measure = PathMeasure().apply { setPath(mark, false) }
            val drawn = Path()
            val stroke = Stroke(width = 2.1f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
            onDrawBehind {
                drawn.reset()
                measure.getSegment(0f, measure.length * progress(), drawn, true)
                drawPath(drawn, color, style = stroke)
            }
        },
    )
}

@Composable
private fun EventFilters(place: WorkspacePlace, compact: Boolean) {
    val context = LocalContext.current
    val day = place.day
    fun selectDay() {
        val current = day ?: LocalDate.now()
        DatePickerDialog(
                context,
                { _, year, month, date ->
                    place.day = LocalDate.of(year, month + 1, date)
                    place.events.requestScrollToItem(0)
                },
                current.year,
                current.monthValue - 1,
                current.dayOfMonth,
            )
            .show()
    }
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
        verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        if (day == null && compact) {
            FilterMenu(
                listOf(localCopy("Upcoming"), localCopy("Past"), localCopy("Filter by date")),
                if (place.past) 1 else 0,
            ) { selected ->
                if (selected == 2) selectDay()
                else {
                    place.past = selected == 1
                    place.events.requestScrollToItem(0)
                }
            }
        } else if (day == null) {
            for (past in listOf(false, true)) {
                FilterChip(
                    selected = place.past == past,
                    onClick = {
                        place.past = past
                        place.events.requestScrollToItem(0)
                    },
                    label = { Text(if (past) localCopy("Past") else localCopy("Upcoming")) },
                    shape = RoundedCornerShape(CoronaStyle.radiusSmall),
                    modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
                )
            }
            IconButton(onClick = ::selectDay, modifier = Modifier.size(CoronaStyle.minimumTarget)) {
                Icon(Icons.Outlined.DateRange, localCopy("Filter by date"), tint = Rose)
            }
        } else {
            TextButton(
                onClick = ::selectDay,
                modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
            ) {
                Icon(Icons.Outlined.DateRange, localCopy("Filter by date"))
                Spacer(Modifier.width(CoronaStyle.compact))
                Text(day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)))
            }
            IconButton(
                onClick = {
                    place.day = null
                    place.events.requestScrollToItem(0)
                },
                modifier = Modifier.size(CoronaStyle.minimumTarget),
            ) {
                Icon(Icons.Outlined.Close, localCopy("Clear date"))
            }
        }
    }
}

@Composable
internal fun Events(hub: Hub, place: WorkspacePlace) {
    val compact = compactList()
    val day = place.day
    val past = place.past
    val now = System.currentTimeMillis()
    val filtered =
        if (day != null) {
            val zone = ZoneId.systemDefault()
            val first = day.atStartOfDay(zone).toInstant().toEpochMilli()
            val next = day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
            hub.events.filter { onEventDay(it.start, it.end, first, next) }
        } else {
            val list = hub.events.filter { (it.end <= now) == past }
            if (past) list.asReversed() else list
        }
    val save = LocalSave.current
    LazyColumn(Modifier.fillMaxSize(), state = place.events, contentPadding = outer) {
        item(key = "filters", contentType = "filters") { EventFilters(place, compact) }
        if (filtered.isEmpty())
            item(key = "empty", contentType = "notice") {
                Text(
                    when {
                        day != null -> localCopy("No events on this day.")
                        past -> localCopy("No events")
                        else -> localCopy("Nothing planned here yet.")
                    },
                    Modifier.padding(vertical = CoronaStyle.inset).semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    color = Quiet,
                )
            }
        items(filtered, key = { it.id }, contentType = { "event" }) { event ->
            EventRow(hub, event, compact)
            if (event.end > now) Vote(hub, event)
            HorizontalDivider(Modifier.padding(vertical = CoronaStyle.gap))
        }
        item(key = "export", contentType = "export") {
            TextButton(onClick = { save(hub.path + "/calendar.ics", "Events.ics") }) {
                Text(localCopy("Export calendar"))
            }
        }
    }
}
