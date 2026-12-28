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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.graphics.Color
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

val LocalUpload = staticCompositionLocalOf<() -> Unit> { {} }
val LocalSave = staticCompositionLocalOf<(String, String) -> Unit> { { _, _ -> } }

@Composable
fun Workspace(hub: Hub) {
    var target by rememberSaveable { mutableStateOf("") }
    val open =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
            it?.let(hub::upload)
        }
    val save =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("application/octet-stream")
        ) {
            if (it != null && target.isNotEmpty()) hub.download(it, target)
        }
    BackHandler(enabled = hub.tab != Destination.Spaces && hub.screen.isEmpty() && !hub.searching) {
        hub.openTab(Destination.Spaces)
    }
    CompositionLocalProvider(
        LocalUpload provides { open.launch(arrayOf("*/*")) },
        LocalSave provides
            { path: String, name: String ->
                target = path
                save.launch(name)
            },
    ) {
        BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            val wide = maxWidth >= 600.dp
            val smallTitle = maxWidth < 360.dp || LocalDensity.current.fontScale > 1.3f
            val keyboard = WindowInsets.ime.getBottom(LocalDensity.current) > 0
            val compactInput =
                keyboard && maxHeight < 320.dp &&
                    (hub.tab == Destination.Chat || hub.tab == Destination.Drive)
            Row {
                if (wide && !compactInput) WorkspaceRail(hub)
                Column(Modifier.weight(1f)) {
                    if (!hub.online) {
                        TextButton(onClick = hub::logout) {
                            Text(localCopy("Reconnecting…  Sign out"))
                        }
                    }
                    if (hub.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                    if (!compactInput) WorkspaceHeader(hub, smallTitle)
                    Box(
                        Modifier.weight(1f).fillMaxWidth(),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Box(Modifier.widthIn(max = 780.dp).fillMaxSize()) {
                            if (hub.space.id == 0L) Empty(hub) else ActiveDestination(hub)
                        }
                    }
                    if (!wide && !keyboard) WorkspaceBar(hub)
                }
            }
            if (hub.searching) SearchSpace(hub) else if (hub.screen.isNotEmpty()) Sheet(hub)
        }
    }
}

@Composable
private fun DestinationIcon(hub: Hub, tab: Destination) {
    val count =
        when (tab) {
            Destination.Chat -> hub.rooms.sumOf(hub::unread)
            Destination.Calls -> hub.calls.size
            else -> 0
        }
    val tint = if (tab == hub.tab) tab.accent else Quiet
    if (count > 0) {
        BadgedBox(
            badge = {
                if (tab == Destination.Chat) UnreadBadge(count)
                else Badge { Text(count.toString()) }
            }
        ) { AppSymbol(tab, tint) }
    } else AppSymbol(tab, tint)
}

@Composable
private fun WorkspaceRail(hub: Hub) {
    NavigationRail(
        containerColor = Panel,
        windowInsets = WindowInsets(0, 0, 0, 0),
        modifier = Modifier.fillMaxHeight().verticalScroll(rememberScrollState()),
    ) {
        for (tab in Destination.entries) {
            NavigationRailItem(
                selected = tab == hub.tab,
                onClick = { hub.openTab(tab) },
                icon = { DestinationIcon(hub, tab) },
                label = { Text(tab.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                colors =
                    NavigationRailItemDefaults.colors(
                        selectedTextColor = tab.accent,
                        indicatorColor = tab.accent.copy(.15f),
                        unselectedTextColor = Quiet,
                    ),
            )
        }
    }
}

@Composable
private fun WorkspaceBar(hub: Hub) {
    NavigationBar(containerColor = Panel, windowInsets = WindowInsets(0, 0, 0, 0)) {
        for (tab in Destination.entries) {
            NavigationBarItem(
                selected = tab == hub.tab,
                onClick = { hub.openTab(tab) },
                icon = { DestinationIcon(hub, tab) },
                label = { Text(tab.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                colors =
                    NavigationBarItemDefaults.colors(
                        selectedTextColor = tab.accent,
                        indicatorColor = tab.accent.copy(.15f),
                        unselectedTextColor = Quiet,
                    ),
            )
        }
    }
}

@Composable
private fun WorkspaceHeader(hub: Hub, smallTitle: Boolean) {
    val tab = hub.tab
    Row(
        Modifier.fillMaxWidth().padding(horizontal = CoronaStyle.gap).heightIn(min = 64.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
    ) {
        if (hub.space.id == 0L) {
            Brand()
            Spacer(Modifier.weight(1f))
        } else {
            if (tab == Destination.Spaces) Brand(showName = false)
            TextButton(
                onClick = { hub.panel("spaces") },
                modifier =
                    Modifier.weight(1f).heightIn(min = CoronaStyle.minimumTarget).semantics {
                        contentDescription = localCopy("Switch space")
                    },
                contentPadding = PaddingValues(horizontal = CoronaStyle.compact, vertical = 4.dp),
                shape = RoundedCornerShape(CoronaStyle.radiusSmall),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    val chat = tab == Destination.Chat && !hub.direct
                    val showSpace =
                        tab == Destination.Spaces || tab == Destination.Chat && hub.direct
                    Column(Modifier.weight(1f, fill = false)) {
                        Text(
                            when {
                                showSpace -> hub.space.name
                                chat -> hub.room?.let { "# " + it.name } ?: tab.title
                                else -> tab.title
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = Snow,
                            style =
                                if (smallTitle) MaterialTheme.typography.titleMedium
                                else MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.SemiBold,
                        )
                        if (!showSpace)
                            Text(
                                hub.space.name,
                                color = Quiet,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodySmall,
                            )
                    }
                    Icon(Icons.Outlined.ArrowDropDown, null, tint = tab.accent)
                }
            }
        }
        if (hub.space.id != 0L && (tab == Destination.Spaces || tab == Destination.Chat)) {
            IconButton(onClick = { hub.searching = true }) {
                Icon(Icons.Outlined.Search, localCopy("Search this space"))
            }
        }
        if (tab == Destination.Spaces) {
            IconButton(onClick = { hub.panel("account") }) {
                Box(Modifier.semantics { contentDescription = localCopy("Account") }) {
                    Face(hub.me.name, hub.me.id)
                }
            }
        } else if (hub.space.id != 0L) {
            if (tab == Destination.Chat) {
                val entry = hub.room?.let { hub.callEntry(it) } ?: CallEntry.Unavailable
                // The live room already has the return strip above this row.
                if (entry != CallEntry.Restore) {
                    IconButton(
                        onClick = { hub.room?.let(hub::call) },
                        enabled = entry != CallEntry.Unavailable,
                    ) {
                        Icon(Icons.Outlined.Phone, localCopy("Call channel"))
                    }
                }
            }
            if (tab == Destination.Chat || tab == Destination.Events) {
                IconButton(onClick = { hub.panel("plan") }) {
                    Icon(Icons.Outlined.DateRange, localCopy("Plan event"))
                }
            }
            if (tab == Destination.Drive) {
                val upload = LocalUpload.current
                Button(
                    onClick = upload,
                    enabled = !hub.busy && !hub.paused,
                    shape = RoundedCornerShape(CoronaStyle.radius),
                    contentPadding = PaddingValues(horizontal = CoronaStyle.gap),
                    modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
                ) {
                    if (!smallTitle) {
                        Icon(Icons.Outlined.Add, null, Modifier.size(20.dp))
                        Spacer(Modifier.width(CoronaStyle.compact))
                    }
                    Text(localCopy("Upload"))
                }
            }
        }
    }
}

@Composable
private fun ActiveDestination(hub: Hub) {
    AnimatedContent(
        targetState = hub.tab,
        transitionSpec = {
            val sign = if (targetState > initialState) 1 else -1
            (fadeIn(tween(CoronaStyle.response)) +
                slideInHorizontally(tween(CoronaStyle.transition)) { sign * it / 40 }) togetherWith
                fadeOut(tween(CoronaStyle.response / 2))
        },
        label = "Product",
    ) { tab ->
        when (tab) {
            Destination.Spaces -> key(hub.space.id) { Spaces(hub) }
            Destination.Chat -> Chat(hub)
            Destination.Drive -> key(hub.space.id) { Drive(hub) }
            Destination.Events -> Events(hub)
            Destination.Calls -> Calls(hub)
        }
    }
}
