package org.pstpn.corona

import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*

enum class Destination(private val key: String, val accent: Color) {
    Spaces("Spaces", Pearl),
    Chat("Chat", Sky),
    Drive("Drive", Jade),
    Events("Events", Rose),
    Calls("Calls", Iris);

    // The activity can be recreated in another language in the same process.
    val title: String
        get() = localCopy(key)
}

val LocalSave = staticCompositionLocalOf<(String, String) -> Unit> { { _, _ -> } }

// AnimatedContent keeps its outgoing tree mounted until the fade ends.
// Empty areas in the incoming screen must not expose the old buttons.
internal fun Modifier.interactiveWhen(active: Boolean): Modifier {
    if (active) return this
    return clearAndSetSemantics {}.pointerInput(Unit) {
        awaitPointerEventScope {
            while (true) {
                awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
            }
        }
    }
}

internal fun returnLabel(
    path: String,
    title: String,
    chatPath: String?,
    spaceName: String?,
): String? =
    when {
        path == chatPath -> null
        title.startsWith('#') && !spaceName.isNullOrBlank() -> "$spaceName · $title"
        else -> title
    }

@Composable
internal fun Workspace(hub: Hub, places: WorkspacePlaces, anchor: CallAnchor) {
    val session = hub.service
    var saving by remember(session) { mutableStateOf("") }
    val save =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("application/octet-stream")
        ) {
            if (it != null && saving.isNotEmpty()) hub.download(it, saving)
            saving = ""
        }
    val memberships = remember(hub.spaces) { hub.spaces.mapTo(mutableSetOf()) { it.id } }
    SideEffect(memberships) { places.retain(memberships) }
    val sid = hub.space.id
    val place = remember(places, sid) { places[sid] }
    val photos = remember(session, sid) { PhotoPresentation() }
    val messageAnchor = remember(session, sid) { MessageAnchor() }
    fun choose(tab: Destination) {
        if (tab == hub.tab) place.returnToTop(tab)
        hub.openTab(tab)
    }
    val visible = hub.callTarget == null || hub.minimized
    CompositionLocalProvider(
        LocalPhotos provides photos,
        LocalMessageAnchor provides messageAnchor,
        LocalAttachmentAnchor provides remember(session, sid) { AttachmentAnchor() },
        LocalVoiceNotes provides rememberVoiceNotes(hub),
        LocalSave provides
            { path: String, name: String ->
                saving = path
                save.launch(name)
            },
    ) {
        BoxWithConstraints(
            Modifier.fillMaxSize().safeDrawingPadding().imePadding().onPlaced { messageAnchor.root = it }
        ) {
            // A side cutout can take a landscape phone just below 600 dp.
            // Keep the navigation on the side in either orientation.
            val wide = maxWidth >= 600.dp || (maxHeight < 420.dp && maxWidth >= 480.dp)
            val density = LocalDensity.current
            val smallTitle = maxWidth < 360.dp || density.fontScale > 1.3f
            val iconsOnly = maxWidth / density.fontScale < 350.dp
            val ime = WindowInsets.ime
            val keyboard by remember(density, ime) { derivedStateOf { ime.getBottom(density) > 0 } }
            // Let the IME handle the first Back. The next one leaves the tab.
            BackHandler(
                enabled = visible && !keyboard && hub.tab != Destination.Spaces && hub.screen.isEmpty() && !hub.searching
            ) { hub.openTab(Destination.Spaces) }
            val compactInput =
                keyboard &&
                    maxHeight < 210.dp &&
                    (hub.tab == Destination.Chat || hub.tab == Destination.Drive)
            val route = hub.callTarget
            val label = route?.let { call ->
                val origin =
                    call.path.substringAfter("/spaces/").substringBefore('/').toLongOrNull()
                val title = hub.spaces.firstOrNull { it.id == origin }?.name
                val current = when (hub.tab) {
                    Destination.Chat -> hub.channel + "/call"
                    Destination.Calls -> place.selectedCallRoom(hub)?.let(hub::callPath)
                    else -> null
                }
                returnLabel(call.path, call.name, current, title)
            }
            val inlineCall =
                route != null &&
                    label == null &&
                    !compactInput &&
                    !smallTitle &&
                    hub.online &&
                    hub.navigation.pending == null
            Row {
                if (wide && !compactInput) WorkspaceRail(hub, this@BoxWithConstraints.maxHeight, ::choose)
                Column(Modifier.weight(1f)) {
                    if (route != null && !inlineCall) {
                        Box(
                            Modifier.fillMaxWidth().padding(horizontal = CoronaStyle.gap),
                            contentAlignment = Alignment.Center,
                        ) {
                            ReturnToCall(anchor, label) { hub.minimized = false }
                        }
                    }
                    if (hub.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                    if (!compactInput || hub.navigation.pending != null)
                        WorkspaceHeader(hub, smallTitle, if (inlineCall) anchor else null)
                    Box(
                        Modifier.weight(1f).fillMaxWidth(),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Box(Modifier.widthIn(max = 780.dp).fillMaxSize()) {
                            if (sid == 0L) Empty(hub)
                            else key(sid) { ActiveDestination(hub, place) }
                        }
                    }
                    if (!wide && !keyboard) WorkspaceBar(hub, iconsOnly, ::choose)
                }
            }
            when {
                hub.searching -> SearchSpace(hub)
                hub.screen == "file" && hub.selected.picture ->
                    PhotoViewer(hub, hub.selected, photos)
                hub.screen.isNotEmpty() -> Sheet(hub)
            }
            hub.attachment?.let { choice ->
                if (hub.matchesAttachment(choice)) key(choice) { AttachmentSheet(hub, choice) }
                else SideEffect { hub.dismissAttachment(choice) }
            }
        }
    }
}

@Composable
private fun DestinationIcon(hub: Hub, tab: Destination) {
    val count =
        when (tab) {
            Destination.Chat -> hub.rooms.sumOf(hub::unread)
            Destination.Calls -> hub.calls.count { room ->
                room.callPath != hub.callTarget?.path && room.list("peers").any { it.optLong("user") != hub.me.id }
            }
            else -> 0
        }
    val tint = if (tab == hub.tab) tab.accent else Quiet
    if (count > 0) {
        BadgedBox(
            badge = {
                if (tab == Destination.Chat) UnreadBadge(count)
                else Badge { Text(count.toString()) }
            }
        ) {
            AppSymbol(tab, tint)
        }
    } else AppSymbol(tab, tint)
}

@Composable
private fun WorkspaceRail(hub: Hub, height: Dp, choose: (Destination) -> Unit) {
    val iconsOnly = height < 416.dp || LocalDensity.current.fontScale > 1.25f
    // Reserve the rail's two edge insets and four inter-item gaps before
    // dividing the safe area. Very short split windows can still scroll.
    val slot = ((height - 24.dp) / Destination.entries.size)
        .coerceIn(CoronaStyle.minimumTarget, 56.dp)
    NavigationRail(
        containerColor = Panel,
        windowInsets = WindowInsets(0, 0, 0, 0),
        modifier = Modifier.fillMaxHeight().verticalScroll(rememberScrollState()),
    ) {
        for (tab in Destination.entries) {
            NavigationRailItem(
                selected = tab == hub.tab,
                onClick = { choose(tab) },
                modifier = if (iconsOnly) Modifier.height(slot).semantics { contentDescription = tab.title } else Modifier,
                icon = { DestinationIcon(hub, tab) },
                label = if (iconsOnly) null else ({ Text(tab.title) }),
                colors =
                    NavigationRailItemDefaults.colors(
                        selectedTextColor = tab.accent,
                        indicatorColor = Color.Transparent,
                        unselectedTextColor = Quiet,
                    ),
            )
        }
    }
}

@Composable
private fun WorkspaceBar(hub: Hub, iconsOnly: Boolean, choose: (Destination) -> Unit) {
    // The full-size section label stays in the header when five labels no
    // longer fit. Keep each destination in its original column.
    NavigationBar(
        containerColor = Panel,
        windowInsets = WindowInsets(0, 0, 0, 0),
        modifier = Modifier.then(if (iconsOnly) Modifier.height(64.dp) else Modifier),
    ) {
        for (tab in Destination.entries) {
            NavigationBarItem(
                selected = tab == hub.tab,
                onClick = { choose(tab) },
                modifier = Modifier.semantics { if (iconsOnly) contentDescription = tab.title },
                icon = { DestinationIcon(hub, tab) },
                label = if (iconsOnly) null else ({ Text(tab.title) }),
                colors =
                    NavigationBarItemDefaults.colors(
                        selectedTextColor = tab.accent,
                        indicatorColor = Color.Transparent,
                        unselectedTextColor = Quiet,
                    ),
            )
        }
    }
}

@Composable
private fun WorkspaceHeader(hub: Hub, compact: Boolean, returnAnchor: CallAnchor?) {
    val tab = hub.tab
    val space = hub.space
    val pending = hub.navigation.pending
    Row(
        Modifier.fillMaxWidth().padding(horizontal = CoronaStyle.gap).heightIn(min = 64.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        if (pending != null && hub.screen != "spaces") {
            SpaceProgress(pending, failed = false, onCancel = hub::cancelSwitch)
            return@Row
        }
        if (space.id == 0L) {
            Brand(showName = !compact && hub.online)
            Spacer(Modifier.weight(1f))
        } else {
            val channel = if (tab == Destination.Chat && !hub.direct) hub.room else null
            val location = channel?.let { "#" + it.name } ?: tab.title
            TextButton(
                onClick = { hub.panel("spaces") },
                modifier =
                    Modifier.weight(1f).heightIn(min = CoronaStyle.minimumTarget).semantics {
                        contentDescription = localCopy("Switch space")
                        stateDescription = space.name + " · " + location
                    },
                contentPadding = PaddingValues(horizontal = CoronaStyle.compact, vertical = 4.dp),
                shape = RoundedCornerShape(CoronaStyle.radiusSmall),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (tab == Destination.Chat && !compact && returnAnchor == null && hub.online) {
                        Face(space.name, if (hub.direct) space.optLong("peer") else space.id)
                        Spacer(Modifier.width(CoronaStyle.compact))
                    }
                    Column(Modifier.weight(1f, fill = false)) {
                        Text(
                            space.name,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = Snow,
                            style =
                                if (compact || tab == Destination.Chat) MaterialTheme.typography.titleMedium
                                else MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.SemiBold,
                        )
                        if (tab != Destination.Chat || !hub.direct)
                            Text(
                                location,
                                color = if (tab == Destination.Chat) Quiet else tab.accent,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.labelLarge,
                            )
                    }
                    Icon(
                        Icons.Outlined.ArrowDropDown,
                        null,
                        tint = if (tab == Destination.Chat) Quiet else tab.accent,
                    )
                }
            }
        }
        if (!hub.online) {
            Text(
                if (hub.retrying) localCopy("Reconnecting…") else localCopy("Connection lost"),
                Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.labelMedium,
                color = Quiet,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            IconButton(
                onClick = hub::reconnect,
                enabled = !hub.retrying,
                modifier =
                    Modifier.size(CoronaStyle.minimumTarget).semantics {
                        contentDescription = localCopy("Retry")
                    },
            ) {
                if (hub.retrying)
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                else Icon(Icons.Outlined.Refresh, null, tint = tab.accent)
            }
        } else if (space.id != 0L) {
            if (returnAnchor != null) ReturnToCall(returnAnchor) { hub.minimized = false }
            if (tab != Destination.Drive)
                IconButton(onClick = { hub.searching = true }, modifier = Modifier.pressRays()) {
                    Icon(Icons.Outlined.Search, localCopy("Search this space"))
                }
            if (tab == Destination.Chat) {
                val entry = hub.room?.let { hub.callEntry(it) } ?: CallEntry.Unavailable
                if (entry == CallEntry.Open) {
                    FilledTonalIconButton(
                        onClick = { hub.room?.let(hub::call) },
                        colors =
                            IconButtonDefaults.filledTonalIconButtonColors(
                                containerColor = Color(0xFF1B222E),
                                contentColor = Snow,
                            ),
                    ) {
                        Icon(
                            Icons.Outlined.Phone,
                            if (hub.direct) localCopy("Call") else localCopy("Call channel"),
                        )
                    }
                }
            }
            if (tab == Destination.Drive || tab == Destination.Events) {
                val event = tab == Destination.Events
                val target = if (event) null else hub.uploadDestination
                Button(
                    onClick = {
                        if (event) hub.panel("plan") else target?.let(hub::chooseAttachment)
                    },
                    enabled = if (event) !hub.paused else target != null,
                    shape = RoundedCornerShape(CoronaStyle.radius),
                    contentPadding = PaddingValues(horizontal = CoronaStyle.gap),
                    modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget)
                        .pressRays(Coal, if (event) !hub.paused else target != null),
                ) {
                    if (compact)
                        Icon(
                            Icons.Outlined.Add,
                            if (event) localCopy("Plan event") else localCopy("Upload"),
                        )
                    else {
                        Icon(Icons.Outlined.Add, null, Modifier.size(20.dp))
                        Spacer(Modifier.width(CoronaStyle.compact))
                        Text(if (event) localCopy("New event") else localCopy("Upload"))
                    }
                }
            }
        }
        if (tab == Destination.Spaces) {
            IconButton(onClick = { hub.panel("account") }, modifier = Modifier.pressRays()) {
                Box(Modifier.semantics { contentDescription = localCopy("Account") }) {
                    Face(hub.me.name, hub.me.id)
                }
            }
        }
    }
}


@Composable
private fun ActiveDestination(hub: Hub, place: WorkspacePlace) {
    val motion = hub.foreground && interactionMotion()
    val travel = with(LocalDensity.current) { 3.dp.roundToPx() }
    AnimatedContent(
        targetState = hub.tab,
        transitionSpec = {
            val sign = if (targetState > initialState) -1 else 1
            if (!motion) (EnterTransition.None togetherWith ExitTransition.None).using(null)
            else ((fadeIn(tween(128, easing = chatEase), initialAlpha = .55f) +
                slideInHorizontally(tween(128, easing = chatEase)) { sign * travel }) togetherWith
                fadeOut(tween(96, easing = chatEase))).using(null)
        },
        label = "Product",
    ) { tab ->
        Box(Modifier.interactiveWhen(tab == hub.tab)) {
            when (tab) {
                Destination.Spaces -> Spaces(hub, place)
                Destination.Chat -> Chat(hub)
                Destination.Drive -> Drive(hub, place)
                Destination.Events -> Events(hub, place)
                Destination.Calls -> Calls(hub, place)
            }
        }
    }
}
