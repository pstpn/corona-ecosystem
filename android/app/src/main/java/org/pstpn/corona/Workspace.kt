package org.pstpn.corona

import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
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

enum class Destination(val title: String, val accent: Color) {
    Spaces(localCopy("Spaces"), Pearl),
    Chat(localCopy("Chat"), Sky),
    Drive(localCopy("Drive"), Jade),
    Events(localCopy("Events"), Rose),
    Calls(localCopy("Calls"), Iris),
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
            val wide = maxWidth >= 720.dp
            val keyboard = WindowInsets.ime.getBottom(LocalDensity.current) > 0
            val compactChat = hub.tab == Destination.Chat && keyboard && maxHeight < 320.dp
            Row {
                if (wide && !compactChat) WorkspaceRail(hub)
                Column(Modifier.weight(1f)) {
                    if (!hub.online) {
                        TextButton(onClick = hub::logout) {
                            Text(localCopy("Reconnecting…  Sign out"))
                        }
                    }
                    if (hub.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                    if (!compactChat) WorkspaceHeader(hub)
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
private fun DestinationIcon(tab: Destination, callCount: Int) {
    if (tab == Destination.Calls && callCount > 0) {
        BadgedBox(badge = { Badge { Text(callCount.toString()) } }) { AppSymbol(tab) }
    } else AppSymbol(tab)
}

@Composable
private fun WorkspaceRail(hub: Hub) {
    NavigationRail(containerColor = Coal) {
        for (tab in Destination.entries) {
            NavigationRailItem(
                selected = tab == hub.tab,
                onClick = { hub.openTab(tab) },
                icon = { DestinationIcon(tab, hub.calls.size) },
                label = { Text(tab.title) },
            )
        }
    }
}

@Composable
private fun WorkspaceBar(hub: Hub) {
    NavigationBar(containerColor = Color(0xFF16151B), windowInsets = WindowInsets(0, 0, 0, 0)) {
        for (tab in Destination.entries) {
            NavigationBarItem(
                selected = tab == hub.tab,
                onClick = { hub.openTab(tab) },
                icon = { DestinationIcon(tab, hub.calls.size) },
                label = { Text(tab.title) },
            )
        }
    }
}

@Composable
private fun WorkspaceHeader(hub: Hub) {
    val tab = hub.tab
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 14.dp).heightIn(min = 60.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (hub.space.id == 0L) {
            Brand()
            Spacer(Modifier.weight(1f))
        } else {
            if (tab == Destination.Spaces) {
                Brand()
                Spacer(Modifier.width(10.dp))
            }
            TextButton(
                onClick = { hub.panel("spaces") },
                modifier =
                    Modifier.weight(1f).semantics {
                        contentDescription = localCopy("Switch space")
                    },
                contentPadding = PaddingValues(horizontal = 4.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    val chat = tab == Destination.Chat && !hub.direct
                    val showSpace =
                        tab == Destination.Spaces || tab == Destination.Chat && hub.direct
                    Column(Modifier.weight(1f, fill = false)) {
                        Text(
                            when {
                                showSpace -> hub.space.name
                                chat -> "# " + (hub.room?.name ?: tab.title)
                                else -> tab.title
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = Snow,
                            fontSize = if (showSpace) 16.sp else 20.sp,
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
                    Icon(Icons.Outlined.ArrowDropDown, null)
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
                IconButton(
                    onClick = { hub.room?.let(hub::call) },
                    enabled = entry != CallEntry.Unavailable,
                ) {
                    Icon(
                        Icons.Outlined.Phone,
                        localCopy(
                            if (entry == CallEntry.Restore) "Return to call" else "Call channel"
                        ),
                    )
                }
            }
            if (tab == Destination.Chat || tab == Destination.Events) {
                IconButton(onClick = { hub.panel("plan") }) {
                    Icon(Icons.Outlined.DateRange, localCopy("Plan event"))
                }
            }
            if (tab == Destination.Drive) {
                val upload = LocalUpload.current
                FilledTonalButton(onClick = upload) { Text(localCopy("Upload")) }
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
            (fadeIn(tween(130)) + slideInHorizontally(tween(165)) { sign * it / 40 }) togetherWith
                fadeOut(tween(85))
        },
        label = "Product",
    ) { tab ->
        when (tab) {
            Destination.Spaces -> Spaces(hub)
            Destination.Chat -> Chat(hub)
            Destination.Drive -> Drive(hub)
            Destination.Events -> Events(hub)
            Destination.Calls -> Calls(hub)
        }
    }
}
