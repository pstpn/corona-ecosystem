package org.pstpn.corona

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*

internal enum class SearchKind(val wire: String, val label: String) {
    All("all", "All"),
    Message("message", "Messages"),
    File("file", "Files"),
    Event("event", "Events"),
    Person("person", "People"),
    Channel("channel", "Channels"),
}

internal data class SearchQuery(
    val text: String = "",
    val kind: SearchKind = SearchKind.All,
    val related: Boolean = true,
) {
    val filtered
        get() = kind != SearchKind.All || !related

    fun resetFilters() = SearchQuery(text = text)

    fun edit(input: String): SearchQuery {
        val limit =
            if (input.codePointCount(0, input.length) > 180) input.offsetByCodePoints(0, 180)
            else input.length
        return copy(text = input.substring(0, limit))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchSpace(hub: Hub) {
    val client = hub.service ?: return
    val space = hub.space
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    val modal =
        rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        )
    var query by remember(client, space.id) { mutableStateOf(SearchQuery()) }
    var attempt by remember { mutableIntStateOf(0) }
    var hits by remember(query, attempt) { mutableStateOf(emptyList<Obj>()) }
    var status by remember(query, attempt) { mutableStateOf("") }
    var retry by remember(query, attempt) { mutableStateOf(false) }
    val request = query
    val path = hub.path
    val rooms = remember(hub.snapshot) { hub.rooms.associateBy { it.id } }
    fun close(after: () -> Unit = {}) {
        scope.launch {
            modal.hide()
            if (!modal.isVisible && hub.service === client && hub.space.id == space.id) {
                hub.searching = false
                after()
            }
        }
    }

    fun open(item: Obj) {
        if (request != query || space.id != hub.space.id) return
        val room = item.optLong("room")
        when (item.text("kind")) {
            "message",
            "channel" -> {
                if (room !in rooms) status = localCopy("Message no longer available.")
                else
                    close {
                        hub.openRoom(room, if (item.text("kind") == "message") item.id else null)
                    }
            }
            "file" -> {
                val file = hub.files.find { it.id == item.id }
                if (file == null) status = localCopy("File no longer available")
                else
                    close {
                        hub.openTab(Destination.Drive)
                        hub.panel("file", file)
                    }
            }
            "event" -> {
                val event = hub.events.find { it.id == item.id }
                if (event == null) status = localCopy("Event no longer available")
                else
                    close {
                        hub.openTab(Destination.Events)
                        hub.panel("event", event)
                    }
            }
            "person" ->
                close {
                    when {
                        item.id == hub.me.id -> hub.panel("account")
                        hub.direct -> hub.openTab(Destination.Chat)
                        else -> hub.panel("members", item)
                    }
                }
        }
    }

    LaunchedEffect(client, path, request, attempt) {
        list.requestScrollToItem(0)
        if (request.text.isBlank()) return@LaunchedEffect
        status = localCopy("Searching…")
        delay(120)
        try {
            for (pass in 0..5) {
                val response =
                    client.query(
                        "$path/search",
                        json(
                            "query" to request.text.trim(),
                            "kind" to request.kind.wire,
                            "related" to request.related,
                        ),
                    )
                ensureActive()
                hits = response.list("results")
                if (response.optJSONObject("coverage")?.text("vectors") != "indexing" || pass == 5)
                    break
                if (hits.isNotEmpty()) status = ""
                delay(400L * (pass + 1))
            }
            status = if (hits.isEmpty()) localCopy("No matches") else ""
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (client !== hub.service) return@LaunchedEffect
            if (e is ServiceError && e.code == 401) hub.issue(e)
            else {
                status = (e as? ServiceError)?.message ?: localCopy("Search unavailable")
                retry = true
            }
        }
    }
    val title = localCopy("Search") + " · " + space.name
    ModalBottomSheet(
        onDismissRequest = { hub.searching = false },
        sheetState = modal,
        containerColor = ColorSheet,
        modifier =
            Modifier.semantics { paneTitle = title }
                .onPreviewKeyEvent {
                    if (it.key == Key.Escape && it.type == KeyEventType.KeyDown) {
                        close()
                        true
                    } else false
                },
    ) {
        BoxWithConstraints(Modifier.fillMaxWidth().fillMaxHeight(.97f).imePadding()) {
            val density = LocalDensity.current
            val window = LocalWindowInfo.current.containerSize
            val inline = maxWidth >= 500.dp && window.height < with(density) { 520.dp.roundToPx() }
            val showTitle = maxHeight >= 320.dp
            val short = maxWidth / density.fontScale < 400.dp
            val relatedInMenu = maxWidth / density.fontScale < 325.dp || inline
            Column(Modifier.fillMaxSize().padding(horizontal = CoronaStyle.inset)) {
                if (showTitle) {
                    Row(
                        Modifier.fillMaxWidth().padding(bottom = CoronaStyle.compact),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            title,
                            Modifier.weight(1f).semantics { heading() },
                            style = MaterialTheme.typography.titleLarge,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        CloseSheet({ close() }, localCopy("Close search"))
                    }
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    WorkspaceSearch(
                        hint = localCopy("Search this space"),
                        query = query.text,
                        onChange = { query = query.edit(it) },
                        modifier = Modifier.weight(1f).focusRequester(focus),
                        onClear = {
                            query = query.edit("")
                            focus.requestFocus()
                            keyboard?.show()
                        },
                    )
                    if (inline) SearchOptions(query, short, relatedInMenu, focus) { query = it }
                    if (!showTitle) CloseSheet({ close() }, localCopy("Close search"))
                }
                LaunchedEffect(focus) {
                    withFrameNanos {}
                    focus.requestFocus()
                    keyboard?.show()
                }
                if (!inline) SearchOptions(query, short, relatedInMenu, focus) { query = it }
                LazyColumn(
                    Modifier.fillMaxWidth().weight(1f),
                    state = list,
                    contentPadding = PaddingValues(bottom = CoronaStyle.inset),
                ) {
                    if (query.text.isBlank()) {
                        item(key = "hint", contentType = "notice") {
                            Text(
                                localCopy(
                                    "Messages, files, people, channels and events in this space."
                                ),
                                modifier = Modifier.padding(vertical = CoronaStyle.gap),
                                style = MaterialTheme.typography.bodyMedium,
                                color = Quiet,
                            )
                        }
                        if (!hub.direct && query.kind in listOf(SearchKind.All, SearchKind.Channel))
                            items(
                                rooms.values.toList(),
                                key = { "room-${it.id}" },
                                contentType = { "channel" },
                            ) { room ->
                                WorkspaceChoice(
                                    title = room.name,
                                    current = room.id == hub.rid,
                                    unread = hub.unread(room),
                                    accent = Sky,
                                    onPick = { close { hub.openRoom(room.id) } },
                                ) {
                                    Text(
                                        "#",
                                        color = Sky,
                                        style = MaterialTheme.typography.titleLarge,
                                    )
                                }
                            }
                    }
                    if (status.isNotEmpty()) {
                        item(key = "status", contentType = "notice") {
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = CoronaStyle.minimumTarget),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    status,
                                    Modifier.weight(1f).semantics {
                                        liveRegion = LiveRegionMode.Polite
                                    },
                                    color = Quiet,
                                )
                                if (retry)
                                    TextButton(onClick = { attempt++ }) { Text(localCopy("Retry")) }
                            }
                        }
                    }
                    items(
                        hits,
                        key = { it.text("kind") + "-" + it.id },
                        contentType = { it.text("kind") },
                    ) { item ->
                        SearchResult(item, request.text.trim(), rooms[item.optLong("room")]?.name) {
                            open(item)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SearchOptions(
    query: SearchQuery,
    short: Boolean,
    relatedInMenu: Boolean,
    focus: FocusRequester,
    change: (SearchQuery) -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    val density = LocalDensity.current
    val ime = WindowInsets.ime
    val keyboard = LocalSoftwareKeyboardController.current
    val scope = rememberCoroutineScope()
    var restoreKeyboard by remember { mutableStateOf(false) }
    fun dismissMenu() {
        menu = false
        if (restoreKeyboard)
            scope.launch {
                withFrameNanos {}
                focus.requestFocus()
                keyboard?.show()
            }
    }
    val type = localCopy(query.kind.label)
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box {
            TextButton(
                onClick = {
                    restoreKeyboard = ime.getBottom(density) > 0
                    menu = true
                },
                modifier =
                    Modifier.widthIn(max = 180.dp)
                        .heightIn(min = CoronaStyle.minimumTarget)
                        .semantics { contentDescription = localCopy("Result type") + " · " + type },
            ) {
                Text(
                    type,
                    Modifier.weight(1f, fill = false),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Icon(Icons.Outlined.ArrowDropDown, null)
            }
            DropdownMenu(
                expanded = menu,
                onDismissRequest = ::dismissMenu,
                containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                shape = RoundedCornerShape(CoronaStyle.radius),
            ) {
                for (kind in SearchKind.entries) {
                    DropdownMenuItem(
                        text = { Text(localCopy(kind.label)) },
                        trailingIcon = {
                            if (query.kind == kind) Icon(Icons.Outlined.Check, localCopy("Current"))
                        },
                        modifier = Modifier.semantics { selected = query.kind == kind },
                        onClick = {
                            change(query.copy(kind = kind))
                            dismissMenu()
                        },
                    )
                }
                if (relatedInMenu) {
                    HorizontalDivider()
                    RelatedOption(query, short = false, change)
                }
            }
        }
        if (query.filtered)
            IconButton(
                onClick = { change(query.resetFilters()) },
                modifier = Modifier.size(CoronaStyle.minimumTarget),
            ) {
                Icon(Icons.Outlined.Refresh, localCopy("Reset filters"), tint = Quiet)
            }
        if (!relatedInMenu) RelatedOption(query, short, change)
    }
}

@Composable
private fun RelatedOption(query: SearchQuery, short: Boolean, change: (SearchQuery) -> Unit) {
    Row(
        Modifier.toggleable(
                value = query.related,
                role = Role.Checkbox,
                onValueChange = { change(query.copy(related = it)) },
            )
            .heightIn(min = CoronaStyle.minimumTarget)
            .padding(horizontal = CoronaStyle.compact),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        Checkbox(query.related, onCheckedChange = null)
        Text(
            if (short) localCopy("Related") else localCopy("Related matches"),
            style = MaterialTheme.typography.labelLarge,
            color = if (query.related) Snow else Quiet,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun SearchResult(item: Obj, query: String, channel: String?, activate: () -> Unit) {
    val kind = item.text("kind")
    val tint =
        when (kind) {
            "file" -> Jade
            "event" -> Rose
            "person" -> Pearl
            else -> Sky
        }
    val label =
        when (kind) {
            "file" -> localCopy("File")
            "message" -> channel?.let { "#$it" } ?: localCopy("Message")
            "person" -> localCopy("Member")
            "event" -> localCopy("Event")
            else -> localCopy("Channel")
        }
    val detail = item.text("detail")
    val highlighted =
        remember(detail, query, tint) {
            buildAnnotatedString {
                append(detail)
                val index = detail.indexOf(query, ignoreCase = true)
                if (index >= 0 && query.isNotEmpty()) {
                    addStyle(
                        SpanStyle(color = tint, fontWeight = FontWeight.SemiBold),
                        index,
                        index + query.length,
                    )
                }
            }
        }
    Column(
        Modifier.fillMaxWidth()
            .clickable(role = Role.Button, onClick = activate)
            .heightIn(min = CoronaStyle.minimumTarget)
            .padding(vertical = CoronaStyle.gap),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            item.title,
            fontWeight = FontWeight.SemiBold,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (detail.isNotEmpty())
            Text(highlighted, maxLines = 3, overflow = TextOverflow.Ellipsis, color = Quiet)
        Text(
            if (item.optBoolean("related")) label + " · " + localCopy("Related") else label,
            style = MaterialTheme.typography.labelMedium,
            color = tint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
    HorizontalDivider()
}
