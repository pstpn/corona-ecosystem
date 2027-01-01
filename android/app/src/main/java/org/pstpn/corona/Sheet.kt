package org.pstpn.corona

import android.content.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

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
        remember(client, sheet, space.id, item) {
            mutableStateOf(
                when (sheet) {
                    "editSpace" -> space.name
                    "account" -> hub.me.name
                    else -> ""
                }
            )
        }
    var detail by
        remember(client, sheet, space.id, item) {
            mutableStateOf(
                when (sheet) {
                    "editSpace" -> space.text("about")
                    else -> ""
                }
            )
        }
    fun copy(v: String) {
        ctx.getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("Corona", v))
    }
    if (sheet == "post") {
        val anchor = LocalMessageAnchor.current
        val target = anchor.forItem(item)
        val density = LocalDensity.current
        // Keep the full sheet for long text, assistive navigation and tiny viewports.
        if (target != null && density.fontScale < 1.35f &&
            ctx.getSystemService(android.view.accessibility.AccessibilityManager::class.java)?.isTouchExplorationEnabled != true
        ) {
            val root = anchor.root?.size
            val room = (root?.height ?: 0) - target.bottom
            if (root != null && maxOf(target.top, room) >= with(density) { 152.dp.toPx() }) {
                MessageMenu(hub, item, target, ::copy, hub::close)
                return
            }
        }
    }
    val modal =
        rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        )
    val danger = MaterialTheme.colorScheme.error
    val scope = rememberCoroutineScope()
    val submission = remember(client, sheet, space.id, item) { SheetSubmission() }
    val pending = submission.pending
    DisposableEffect(submission) { onDispose { submission.dismiss() } }
    fun submit(fn: suspend SheetSubmission.() -> Unit) {
        val version = hub.navigation.addressVersion
        hub.run {
            submission.run(
                current = {
                    hub.service === client &&
                        hub.screen == sheet &&
                        hub.selected === item &&
                        hub.space.id == space.id &&
                        hub.navigation.permitsSend(version) &&
                        !(modal.isAnimationRunning && modal.targetValue == SheetValue.Hidden)
                },
                action = fn,
            )
        }
    }
    fun dismiss() {
        submission.dismiss()
        hub.navigation.cancel()
        scope.launch {
            modal.hide()
            if (!modal.isVisible && hub.screen == sheet && hub.selected === item) hub.close()
        }
    }
    if (sheet == "spaces")
        LaunchedEffect(modal) {
            snapshotFlow { modal.isAnimationRunning && modal.targetValue == SheetValue.Hidden }
                .collect { if (it) hub.navigation.cancel() }
        }
    ModalBottomSheet(
        onDismissRequest = {
            if (hub.screen == sheet && hub.selected === item) hub.close()
        },
        sheetState = modal,
        containerColor = ColorSheet,
        modifier =
            Modifier.onPreviewKeyEvent { event ->
                if (event.key == Key.Escape && event.type == KeyEventType.KeyDown) {
                    dismiss()
                    true
                } else false
            },
    ) {
        if (sheet == "spaces") {
            SpaceSwitcher(hub, ::dismiss)
            return@ModalBottomSheet
        }
        if (sheet == "post") {
            MessageActions(hub, item, ::copy, ::dismiss)
            return@ModalBottomSheet
        }
        if (sheet == "file" && audioAttachment(item.text("mime"), item.name)) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = CoronaStyle.inset).padding(bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        localCopy("File"), Modifier.weight(1f).semantics { heading() },
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 2, overflow = TextOverflow.MiddleEllipsis,
                    )
                    CloseSheet(::dismiss)
                }
                RecordingFileRow(hub, item, LocalVoiceNotes.current.audio, inList = false)
            }
            return@ModalBottomSheet
        }
        Column(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(start = CoronaStyle.inset, end = CoronaStyle.inset, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    sheetTitle(sheet, item),
                    modifier = Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                CloseSheet(::dismiss)
            }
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
                    val handle = hub.me.text("handle")
                    val label =
                        if (handle.isEmpty()) client.endpoint else "@$handle · ${client.endpoint}"
                    Text(label, color = Quiet)
                    if (hub.spacesReady) {
                        NotificationSettings(hub)
                        var speech by rememberSaveable(client, space.id) { mutableStateOf(false) }
                        val focus = LocalFocusManager.current
                        TextButton(onClick = { focus.clearFocus(); speech = true }) {
                            Text(localCopy("Transcription"))
                        }
                        if (speech) SpeechPreferences(hub, dismiss = { speech = false })
                        Field(localCopy("Display name"), name, { name = it })
                        Primary(
                            localCopy("Save name"),
                            hub.online && name.isNotBlank() && !pending,
                        ) {
                            submit {
                                await { client.api("/me", "PATCH", json("name" to name)) }
                                await { hub.reload() }
                                hub.close()
                            }
                        }
                    }
                    var confirm by remember { mutableStateOf(false) }
                    if (confirm) {
                        Text(localCopy("Sign out?"), style = MaterialTheme.typography.titleLarge)
                        Text(
                            localCopy("Signing out clears your drafts on this device."),
                            color = Quiet,
                        )
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
                            TextButton(onClick = { confirm = false }) { Text(localCopy("Cancel")) }
                            TextButton(onClick = hub::logout) {
                                Text(localCopy("Sign out"), color = danger)
                            }
                        }
                    } else {
                        TextButton(onClick = { confirm = true }, enabled = !pending) {
                            Text(localCopy("Sign out"), color = danger)
                        }
                    }
                }
                "channel" -> {
                    Field(localCopy("Channel name"), name, { name = it })
                    Text(localCopy("Everyone in this space can read the channel."), color = Quiet)
                    Primary(localCopy("Create channel"), name.isNotBlank()) {
                        submit {
                            val result =
                                await {
                                    client.api(hub.path + "/rooms", "POST", json("name" to name))
                                }
                            await { hub.reload() }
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
                                    await {
                                        client.api(
                                            "/spaces",
                                            "POST",
                                            json(
                                                "name" to name,
                                                "about" to detail,
                                                "color" to hub.spaces.size % 6,
                                            ),
                                        )
                                    }
                                hub.close()
                                hub.reload(result.id)
                            } else {
                                await {
                                    client.api(
                                        hub.path,
                                        "PATCH",
                                        json(
                                            "name" to name,
                                            "about" to detail,
                                            "color" to space.optInt("color"),
                                        ),
                                    )
                                }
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
                            val result =
                                await { client.api("/join", "POST", json("invite" to token)) }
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
                            val result = await { client.api(hub.path + "/invites", "POST") }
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
                "deleteFile",
                "deletePost",
                "cancelEvent",
                "remove",
                "revoke" -> {
                    if (
                        sheet == "deletePost" &&
                            !pending &&
                            hub.currentMessage(item)?.let(hub::rights)?.remove != true
                    ) {
                        Text(localCopy("Message no longer available."), color = Quiet)
                        return@Column
                    }
                    val action =
                        when (sheet) {
                            "deleteFile" -> localCopy("Delete file")
                            "deletePost" -> localCopy("Remove message")
                            "cancelEvent" -> localCopy("Cancel event")
                            "remove" -> if (hub.owner) localCopy("Remove") else localCopy("Leave")
                            else -> localCopy("Revoke unused invites")
                        }
                    Text(
                        when (sheet) {
                            "deleteFile" -> item.name
                            "deletePost" ->
                                localCopy(
                                    "It will disappear for everyone in this channel. Shared files and events stay in their own apps."
                                )
                            "cancelEvent" ->
                                localCopy(
                                    "The event and its announcement will be removed for everyone."
                                )
                            "revoke" ->
                                localCopy("All unused links for this space will stop working.")
                            else -> localCopy("This affects everyone in the space.")
                        },
                        color = Quiet,
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
                        TextButton(onClick = ::dismiss) { Text(localCopy("Cancel")) }
                        TextButton(
                            enabled = !pending && (sheet != "deletePost" || hub.online),
                            onClick = {
                                submit {
                                    if (
                                        sheet == "deletePost" &&
                                            hub.currentMessage(item)?.let(hub::rights)?.remove != true
                                    )
                                        return@submit
                                    val resource =
                                        when (sheet) {
                                            "deleteFile" -> "/files/" + item.id
                                            "deletePost" -> "/messages/" + item.id
                                            "cancelEvent" -> "/events/" + item.id
                                            "remove" -> "/members/" + item.id
                                            else -> "/invites"
                                        }
                                    await { client.api(hub.path + resource, "DELETE") }
                                    if (sheet == "deletePost")
                                        hub.history.confirmedChange(item.id, null)
                                    hub.close()
                                    hub.reload()
                                }
                            },
                        ) {
                            Text(action, color = danger)
                        }
                    }
                }
            }
        }
    }
}

val ColorSheet = Panel

// A write can finish after the sheet was dismissed. Only its original
// presentation may navigate, publish an invitation or close the next sheet.
internal class SheetSubmission {
    private class Request(val current: () -> Boolean)

    private var request by mutableStateOf<Request?>(null)
    val pending
        get() = request != null

    fun dismiss() {
        request = null
    }

    suspend fun run(current: () -> Boolean, action: suspend SheetSubmission.() -> Unit) {
        if (pending || !current()) return
        val owner = Request(current)
        request = owner
        try {
            action()
        } finally {
            if (request === owner) dismiss()
        }
    }

    suspend fun <T> await(operation: suspend () -> T): T {
        val owner = request ?: throw CancellationException()
        val result =
            try {
                operation()
            } catch (error: Exception) {
                if (error is ServiceError && error.code == 401 ||
                    request === owner && owner.current()
                )
                    throw error
                throw CancellationException()
            }
        if (request !== owner || !owner.current()) throw CancellationException()
        return result
    }
}

internal typealias SubmitAction = (suspend SheetSubmission.() -> Unit) -> Unit

@Composable
internal fun CloseSheet(onClose: () -> Unit, label: String = localCopy("Close")) {
    IconButton(onClick = onClose, modifier = Modifier.size(CoronaStyle.minimumTarget)) {
        Icon(Icons.Outlined.Close, label, tint = Quiet)
    }
}

@Composable
internal fun SpaceProgress(
    target: SpaceTarget,
    failed: Boolean,
    onCancel: () -> Unit,
    onRetry: () -> Unit = {},
) {
    val status =
        when {
            failed -> localCopy("Could not open {name}.").replace("{name}", target.name)
            target.name.isEmpty() -> localCopy("Opening…")
            else -> localCopy("Switching to {name}…").replace("{name}", target.name)
        }
    Row(
        Modifier.fillMaxWidth().heightIn(min = CoronaStyle.minimumTarget),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            status,
            Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyMedium,
            color = if (failed) Rose else Pearl,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (failed) {
            TextButton(onClick = onRetry) { Text(localCopy("Retry")) }
            CloseSheet(onCancel)
        } else TextButton(onClick = onCancel) { Text(localCopy("Cancel")) }
    }
}

@Composable
private fun SpaceSwitcher(hub: Hub, dismiss: () -> Unit) {
    val spaceId = hub.space.id
    var query by remember(hub.service, spaceId) { mutableStateOf("") }
    val list = rememberLazyListState()
    val focus = LocalFocusManager.current
    val needle = query.trim()
    val showRooms = !hub.direct
    val channelName = needle.removePrefix("#").trimStart()
    val rooms =
        remember(hub.snapshot, channelName, showRooms) {
            if (showRooms) hub.rooms.filter { it.name.contains(channelName, ignoreCase = true) }
            else emptyList()
        }
    val previousId = hub.previousSpace.takeIf { needle.isEmpty() && it != spaceId }
    val previous = hub.spaces.firstOrNull { it.id == previousId }
    val (directs, groups) =
        remember(hub.spaces, needle, previousId) {
            hub.spaces
                .filter { it.id != previousId && it.name.contains(needle, ignoreCase = true) }
                .partition { it.optLong("peer") > 0 }
        }
    val pending = hub.navigation.pending
    val failed = hub.navigation.failed
    val target = pending ?: failed
    // Keep the popup open when the keyboard moves its anchor to the title row.
    var menu by remember(hub.service, spaceId, target) { mutableStateOf(false) }
    fun pick(group: Obj) {
        focus.clearFocus()
        hub.pickSpace(group)
    }

    fun open(panel: String) {
        menu = false
        focus.clearFocus()
        hub.panel(panel)
    }

    @Composable
    fun PickerActions() {
        Box {
            IconButton(
                onClick = { menu = true },
                modifier = Modifier.size(CoronaStyle.minimumTarget),
            ) {
                Icon(Icons.Outlined.MoreVert, localCopy("More actions"))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                if (showRooms)
                    DropdownMenuItem(
                        text = { Text(localCopy("New channel")) },
                        onClick = { open("channel") },
                    )
                DropdownMenuItem(
                    text = { Text(localCopy("Members")) },
                    onClick = { open("members") },
                )
                if (hub.tab == Destination.Chat && !hub.paused)
                    DropdownMenuItem(
                        text = { Text(localCopy("Plan event")) },
                        onClick = { open("plan") },
                    )
                DropdownMenuItem(
                    text = { Text(localCopy("Create space")) },
                    onClick = { open("space") },
                )
                DropdownMenuItem(
                    text = { Text(localCopy("Join with invitation")) },
                    onClick = { open("join") },
                )
            }
        }
        Spacer(Modifier.width(CoronaStyle.compact))
        CloseSheet(dismiss)
    }

    BoxWithConstraints(Modifier.fillMaxWidth().imePadding()) {
        val showTitle = maxHeight >= 240.dp
        val compact = maxWidth / LocalDensity.current.fontScale < 360.dp
        Column(Modifier.fillMaxWidth().heightIn(max = maxHeight * .95f).padding(horizontal = CoronaStyle.inset)) {
            if (target != null) {
                SpaceProgress(
                    target,
                    failed = failed != null,
                    onCancel = {
                        if (failed != null) hub.navigation.cancel()
                        else {
                            hub.cancelSwitch()
                            dismiss()
                        }
                    },
                    onRetry = { hub.switchTo(target) },
                )
            } else if (showTitle) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        localCopy("Switch space"),
                        Modifier.weight(1f).semantics { heading() },
                        style =
                            if (compact) MaterialTheme.typography.titleMedium
                            else MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    PickerActions()
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(top = if (showTitle) CoronaStyle.compact else 0.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                WorkspaceSearch(
                    quiet = true,
                    hint =
                        if (showRooms) localCopy("Find a channel, space or person")
                        else localCopy("Find a space or person"),
                    placeholder =
                        if (showRooms) localCopy("Space, channel or person")
                        else localCopy("Space or person"),
                    query = query,
                    onChange = {
                        if (target != null) hub.navigation.cancel()
                        query = it
                        list.requestScrollToItem(0)
                    },
                    modifier = Modifier.weight(1f),
                )
                if (!showTitle && target == null) PickerActions()
            }
            LazyColumn(
                state = list,
                modifier = Modifier.weight(1f, fill = false).fillMaxWidth(),
                contentPadding = PaddingValues(bottom = CoronaStyle.inset),
            ) {
                if (groups.isNotEmpty() || previous != null) {
                    item(key = "groups", contentType = "spaces") {
                        PickerHeading(localCopy("Spaces"))
                        SpaceStrip(hub, groups, previous, pending, ::pick)
                    }
                }
                if (rooms.isNotEmpty()) {
                    item(key = "channels", contentType = "heading") {
                        PickerHeading(localCopy("Channels") + " · " + hub.space.name)
                    }
                    items(rooms, key = { "channel-${it.id}" }, contentType = { "channel" }) {
                        Channel(hub, it)
                    }
                }
                if (directs.isNotEmpty()) {
                    item(key = "directs", contentType = "heading") {
                        PickerHeading(localCopy("Direct messages"))
                    }
                    items(directs, key = { "space-${it.id}" }, contentType = { "group" }) {
                        SpaceChoice(hub, it, pending, ::pick)
                    }
                }
                if (groups.isEmpty() && directs.isEmpty() && rooms.isEmpty() && previous == null)
                    item(key = "empty", contentType = "notice") {
                        Text(
                            localCopy("No matches"),
                            Modifier.padding(vertical = CoronaStyle.inset).semantics {
                                liveRegion = LiveRegionMode.Polite
                            },
                            color = Quiet,
                        )
                    }
            }
        }
    }
}

@Composable
private fun SpaceStrip(
    hub: Hub,
    groups: List<Obj>,
    previous: Obj?,
    pending: SpaceTarget?,
    pick: (Obj) -> Unit,
) {
    val current = hub.space.id
    val choices = remember(groups, previous, current) {
        buildList {
            groups.firstOrNull { it.id == current }?.let { add(it) }
            if (previous != null) add(previous)
            addAll(groups.filter { it.id != current })
        }
    }
    LazyRow(
        Modifier.fillMaxWidth().spaceEntrance(hub.foreground && interactionMotion()).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        items(choices, key = { it.id }) { group ->
            val selected = group.id == current
            val waiting = pending?.id == group.id
            val unread = if (selected) hub.rooms.sumOf(hub::unread) else group.optInt("unread")
            Row(
                Modifier.widthIn(min = 48.dp, max = 260.dp).heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
                    .selectable(selected, enabled = !waiting, role = Role.Button) { pick(group) }
                    .semantics {
                        if (group.id == previous?.id) stateDescription = localCopy("Previous space")
                        if (waiting) stateDescription = localCopy("Loading…")
                    }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    group.name, Modifier.weight(1f, fill = false),
                    color = if (selected) Color(0xFFA7E8D0) else Color(0xFFC5CBD6),
                    style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                UnreadBadge(unread)
                if (waiting) CircularProgressIndicator(Modifier.size(16.dp), color = Pearl, strokeWidth = 2.dp)
                else if (selected) Icon(Icons.Outlined.Check, localCopy("Current"), Modifier.size(16.dp), tint = Jade)
            }
        }
    }
}

@Composable
private fun SpaceChoice(hub: Hub, group: Obj, pending: SpaceTarget?, pick: (Obj) -> Unit) {
    val current = group.id == hub.space.id
    val peer = group.optLong("peer")
    WorkspaceChoice(
        title = group.name,
        current = current,
        unread = if (current) hub.rooms.sumOf(hub::unread) else group.optInt("unread"),
        accent = if (peer > 0) Sky else Pearl,
        pending = pending?.id == group.id,
        onPick = { pick(group) },
    ) {
        Face(group.name, if (peer > 0) peer else group.id)
    }
}

@Composable
private fun PickerHeading(label: String) {
    Text(
        label,
        Modifier.padding(top = CoronaStyle.inset, bottom = CoronaStyle.compact).semantics {
            heading()
        },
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
    val selected = hub.selected.id
    val members =
        remember(hub.snapshot, selected) {
            if (selected == 0L) hub.members else hub.members.sortedBy { it.id != selected }
        }
    val density = LocalDensity.current
    val compact =
        LocalWindowInfo.current.containerSize.width < with(density) { 400.dp.roundToPx() } ||
            density.fontScale > 1.2f
    members.forEach { p ->
        val actions: @Composable () -> Unit = {
            if (!hub.direct && p.id != hub.me.id) {
                TextButton(
                    onClick = {
                        submit {
                            val result =
                                await {
                                    client.api(hub.path + "/direct", "POST", json("user" to p.id))
                                }
                            hub.close()
                            hub.switchTo(SpaceTarget(result.id, p.name, Destination.Chat))
                        }
                    }
                ) {
                    Text(localCopy("Chat"))
                }
            }
            if (!hub.direct && p.id == space.optLong("owner"))
                Text(localCopy("Owner"), color = Pearl)
            else if (!hub.direct && (hub.owner || hub.me.id == p.id))
                TextButton(onClick = { hub.panel("remove", p) }) {
                    Text(if (hub.owner) localCopy("Remove") else localCopy("Leave"), color = danger)
                }
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Face(p.name, p.id)
            Column(Modifier.weight(1f)) {
                Text(p.name)
                Text("@" + p.text("handle"), color = Quiet)
                if (compact)
                    FlowRow(itemVerticalAlignment = Alignment.CenterVertically) { actions() }
            }
            if (!compact) actions()
        }
    }
    if (hub.direct) {
        val mine = space.optInt("pausedByMe") == 1
        TextButton(
            onClick = {
                submit {
                    await { client.api(hub.path + "/pause", "POST", json("paused" to !mine)) }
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
    if (videoAttachment(item.text("mime"), item.name)) InlineVideo(hub, file = item)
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
private fun MessageAction(
    label: String,
    symbol: Int,
    modifier: Modifier,
    description: String = label,
    destructive: Boolean = false,
    compact: Boolean = false,
    onClick: () -> Unit,
) {
    val tint = if (destructive) MaterialTheme.colorScheme.error else Snow
    val action = localCopy(description)
    Row(
        modifier
            .heightIn(min = CoronaStyle.minimumTarget)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = action }
            .padding(horizontal = CoronaStyle.compact, vertical = CoronaStyle.compact),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = if (compact) Arrangement.Center else Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        Icon(
            painterResource(symbol),
            null,
            Modifier.size(20.dp),
            tint = if (destructive) tint else Quiet,
        )
        if (!compact) Text(localCopy(label), color = tint, style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
internal fun MessageActions(
    hub: Hub,
    item: Obj,
    copy: (String) -> Unit,
    dismiss: () -> Unit,
    anchored: Boolean = false,
) {
    val message = hub.currentMessage(item)
    val timestamp = remember(item) { date(item.optLong("created"), "d MMM · HH:mm") }
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val compact = anchored && maxHeight < 266.dp * density.fontScale
        val columns = if (compact) 4 else if (!anchored && maxWidth / density.fontScale >= 350.dp) 2 else 1
        val inset = if (anchored) 6.dp else 16.dp
        val perLine = if (maxWidth >= CoronaStyle.minimumTarget * 6 + inset * 2) 6 else 3
        Column(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .then(if (anchored) Modifier else Modifier.imePadding())
                .padding(horizontal = inset, vertical = if (anchored) 5.dp else 8.dp),
            verticalArrangement = Arrangement.spacedBy(if (anchored) 0.dp else 4.dp),
        ) {
            if (!anchored) Row(
                Modifier.fillMaxWidth().padding(start = CoronaStyle.compact),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
            ) {
                FlowRow(
                    Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        item.name.ifBlank { localCopy("Message") },
                        Modifier.semantics { heading() },
                        style = MaterialTheme.typography.titleSmall,
                        color = Snow,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        if ((message?.optLong("edited") ?: 0L) > 0L)
                            timestamp + " · " + localCopy("Edited")
                        else timestamp,
                        style = MaterialTheme.typography.labelMedium,
                        color = Quiet,
                    )
                }
                CloseSheet(dismiss)
            }
            if (message == null) {
                Text(localCopy("Message no longer available."), color = Quiet)
                return@Column
            }
            val rights = hub.rights(message)
            val edit = hub.history.draft.edit
            val body = message.text("text")
            val recording = hub.files.firstOrNull { it.id == message.optLong("file") }
                ?.takeIf { audioAttachment(it.text("mime"), it.name) || videoAttachment(it.text("mime"), it.name) }
            if (!anchored && body.isNotBlank()) {
                Text(
                    body,
                    Modifier.padding(horizontal = CoronaStyle.compact),
                    color = Quiet,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!hub.paused) {
                val marks = hub.reactionMarks(message)
                FlowRow(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                    maxItemsInEachRow = perLine,
                ) {
                    for (symbol in ReactionSymbol.entries) {
                        val mark = marks[symbol.wire] ?: ReactionMark(0, false)
                        ReactionButton(hub, message, symbol.wire, mark, picker = true)
                    }
                }
            }
            if (anchored && !hub.paused)
                HorizontalDivider(Modifier.padding(horizontal = 8.dp), color = Quiet.copy(alpha = .14f))
            FlowRow(
                Modifier.fillMaxWidth(),
                maxItemsInEachRow = columns,
                horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
            ) {
                if (!hub.paused && edit == null)
                    MessageAction("Reply", R.drawable.message_reply, Modifier.weight(1f), compact = compact) {
                        hub.replyTo(message)
                        hub.close()
                    }
                if (body.isNotEmpty())
                    MessageAction(
                        "Copy", R.drawable.message_copy, Modifier.weight(1f), "Copy message", compact = compact,
                    ) {
                        copy(body)
                        hub.close()
                    }
                if (rights.edit && edit == null)
                    MessageAction(
                        "Edit", R.drawable.message_edit, Modifier.weight(1f), "Edit message", compact = compact,
                    ) {
                        hub.beginEdit(message)
                    }
                if (rights.remove && (edit?.id != message.id || !edit.saving))
                    MessageAction(
                        "Delete",
                        R.drawable.message_delete,
                        Modifier.weight(1f),
                        "Remove message",
                        destructive = true, compact = compact,
                    ) {
                        hub.panel("deletePost", message)
                    }
            }
            if (recording != null) {
                RecordingMessageActions(hub, message, recording, LocalVoiceNotes.current, copy)
            }
        }
    }
}
