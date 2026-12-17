package org.pstpn.corona

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchSpace(hub: Hub) {
    val focus = remember { FocusRequester() }
    var query by remember { mutableStateOf("") }
    var related by remember { mutableStateOf(true) }
    var hits by remember { mutableStateOf(listOf<Obj>()) }
    var status by remember { mutableStateOf("") }
    LaunchedEffect(query, related, hub.space.id) {
        hits = emptyList()
        if (query.isBlank()) {
            status = localCopy("Messages, files, people, channels and events in this space.")
            return@LaunchedEffect
        }
        status = localCopy("Searching…")
        delay(110)
        try {
            for (attempt in 0..5) {
                val response =
                    hub.client.api(
                        hub.path + "/search",
                        "POST",
                        json("query" to query, "related" to related),
                    )
                ensureActive()
                hits = response.list("results")
                if (
                    response.optJSONObject("coverage")?.text("vectors") != "indexing" ||
                        attempt == 5
                )
                    break
                if (hits.isNotEmpty()) status = ""
                delay(400L * (attempt + 1))
            }
            status = if (hits.isEmpty()) localCopy("No matches") else ""
        } catch (e: Exception) {
            if (e !is CancellationException) status = e.message ?: localCopy("Search unavailable")
        }
    }
    ModalBottomSheet(
        onDismissRequest = { hub.searching = false },
        sheetState =
            rememberBottomSheetState(
                initialValue = SheetValue.Hidden,
                enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
            ),
        containerColor = ColorSheet,
    ) {
        Column(
            Modifier.fillMaxWidth().fillMaxHeight(.86f).padding(horizontal = 18.dp).imePadding()
        ) {
            Text(
                localCopy("Search") + " " + hub.space.name,
                style = MaterialTheme.typography.titleLarge,
                maxLines = 2,
            )
            OutlinedTextField(
                value = query,
                onValueChange = { query = it.take(180) },
                label = { Text(localCopy("Search this space")) },
                modifier = Modifier.fillMaxWidth().focusRequester(focus),
                singleLine = true,
                trailingIcon =
                    if (query.isEmpty()) null
                    else {
                        {
                            TextButton(
                                onClick = {
                                    query = ""
                                    focus.requestFocus()
                                }
                            ) {
                                Text(localCopy("Clear"))
                            }
                        }
                    },
            )
            LaunchedEffect(Unit) { focus.requestFocus() }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(related, { related = it })
                Text(localCopy("Related matches"))
            }
            if (status.isNotEmpty()) Text(status, color = Quiet)
            LazyColumn(Modifier.weight(1f)) {
                items(hits) { item ->
                    val type = item.text("kind")
                    val color =
                        when (type) {
                            "file" -> Jade
                            "event" -> Rose
                            "person" -> Pearl
                            else -> Sky
                        }
                    Column(
                        Modifier.fillMaxWidth()
                            .clickable {
                                hub.searching = false
                                when (type) {
                                    "channel" -> hub.openRoom(item.optLong("room"))
                                    "message" -> hub.openRoom(item.optLong("room"), item.id)
                                    "file" ->
                                        hub.files
                                            .find { it.id == item.id }
                                            ?.let {
                                                hub.tab = Destination.Drive
                                                hub.panel("file", it)
                                            }
                                    "event" ->
                                        hub.events
                                            .find { it.id == item.id }
                                            ?.let {
                                                hub.tab = Destination.Events
                                                hub.panel("event", it)
                                            }
                                    "person" -> hub.panel("members")
                                }
                            }
                            .padding(vertical = 13.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text(item.title, fontWeight = FontWeight.Bold)
                        if (item.text("detail").isNotEmpty())
                            Text(item.text("detail"), maxLines = 3, color = Quiet)
                        Text(
                            when (type) {
                                "file" -> localCopy("File")
                                "message" -> localCopy("Message")
                                "person" -> localCopy("Member")
                                "event" -> localCopy("Event")
                                else -> localCopy("Channel")
                            } +
                                (if (item.optBoolean("related")) " · " + localCopy("Related")
                                else ""),
                            style = MaterialTheme.typography.labelMedium,
                            color = color,
                        )
                    }
                    HorizontalDivider()
                }
            }
        }
    }
}
