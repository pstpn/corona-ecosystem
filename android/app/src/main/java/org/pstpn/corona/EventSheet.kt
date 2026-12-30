package org.pstpn.corona

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import java.util.*

@Composable
fun DateLine(label: String, value: Long, set: (Long) -> Unit) {
    val ctx = LocalContext.current
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, Modifier.weight(1f).widthIn(min = CoronaStyle.minimumTarget))
        TextButton(
            onClick = {
                val calendar = Calendar.getInstance().apply { timeInMillis = value }
                DatePickerDialog(
                        ctx,
                        { _, year, month, day ->
                            calendar.set(year, month, day)
                            set(calendar.timeInMillis)
                        },
                        calendar.get(Calendar.YEAR),
                        calendar.get(Calendar.MONTH),
                        calendar.get(Calendar.DAY_OF_MONTH),
                    )
                    .show()
            }
        ) {
            Text(date(value, "d MMM yyyy"))
        }
        TextButton(
            onClick = {
                val calendar = Calendar.getInstance().apply { timeInMillis = value }
                TimePickerDialog(
                        ctx,
                        { _, hour, minute ->
                            calendar.set(Calendar.HOUR_OF_DAY, hour)
                            calendar.set(Calendar.MINUTE, minute)
                            set(calendar.timeInMillis)
                        },
                        calendar.get(Calendar.HOUR_OF_DAY),
                        calendar.get(Calendar.MINUTE),
                        true,
                    )
                    .show()
            }
        ) {
            Text(date(value, "HH:mm"))
        }
    }
}

@Composable
internal fun PlanEvent(hub: Hub, submit: SubmitAction) {
    val client = hub.service ?: return
    var name by remember { mutableStateOf("") }
    var detail by remember { mutableStateOf("") }
    var place by remember { mutableStateOf("") }
    var start by remember { mutableLongStateOf((System.currentTimeMillis() / 60000 + 60) * 60000) }
    var end by remember { mutableLongStateOf(start + 3600000) }
    Field(localCopy("Title"), name, { name = it })
    DateLine(localCopy("Starts"), start) {
        start = it
        if (it >= end) end = it + 3600000
    }
    DateLine(localCopy("Ends"), end) { end = it }
    Field(localCopy("Location"), place, { place = it })
    Field(localCopy("Details"), detail, { detail = it }, lines = 5)
    val target = if (hub.tab == Destination.Chat) hub.room else hub.rooms.firstOrNull()
    val base = hub.path
    val destination = if (hub.direct) hub.space.name else target?.name.orEmpty()
    val announcement =
        if (hub.direct) localCopy("New event") + " · " + destination
        else localCopy("Announce in #") + destination
    Primary(
        announcement,
        target != null && !hub.paused && hub.online && name.isNotBlank() && end > start,
    ) {
        if (target == null || hub.path != base || hub.navigation.pending != null) return@Primary
        submit {
            await {
                client.api(
                    base + "/events",
                    "POST",
                    json(
                        "title" to name,
                        "location" to place,
                        "details" to detail,
                        "start" to start,
                        "end" to end,
                        "room" to target.id,
                    ),
                )
            }
            hub.close()
            hub.reload()
        }
    }
}

@Composable
internal fun EventDetails(hub: Hub, item: Obj) {
    val ctx = LocalContext.current
    val client = hub.service ?: return
    val space = hub.space
    val save = LocalSave.current
    val danger = MaterialTheme.colorScheme.error
    val event = hub.events.firstOrNull { it.id == item.id } ?: item
    Text(
        date(event.start, "EEE, d MMM yyyy · HH:mm") + " – " + date(event.end, "d MMM HH:mm"),
        color = Quiet,
    )
    if (event.text("location").isNotEmpty()) Text(event.text("location"))
    if (event.text("details").isNotEmpty()) Text(event.text("details"))
    val attending =
        hub.responses
            .filter {
                it.optLong("event") == event.id && it.text("status") == "going"
            }
            .map { it.optLong("user") }
    Text(attendanceLabel(attending.size), fontWeight = FontWeight.Bold)
    Text(
        hub.members.filter { it.id in attending }.joinToString(", ") { it.name },
        color = Quiet,
    )
    if (event.end > System.currentTimeMillis()) Vote(hub, event)
    hub.rooms
        .firstOrNull { it.id == event.optLong("room") }
        ?.let { room ->
            val entry = hub.callEntry(room)
            TextButton(
                onClick = {
                    hub.close()
                    hub.call(room)
                },
                enabled = entry != CallEntry.Unavailable,
            ) {
                Text(
                    localCopy(
                        if (entry == CallEntry.Restore) "Return to call" else "Open channel call"
                    ),
                    color = if (entry == CallEntry.Unavailable) Quiet else Iris,
                )
            }
        }
    OutlinedButton(
        onClick = {
            save(hub.path + "/events/" + item.id + "/calendar.ics", "Event.ics")
        }
    ) {
        Text(localCopy("Save calendar file"))
    }
    if (!client.nearby)
        TextButton(
            onClick = {
                share(
                    ctx,
                    client.origin + "/events?space=" + space.id + "&event=" + item.id,
                )
            }
        ) {
            Text(localCopy("Share link"))
        }
    if (hub.owner || item.optLong("user") == hub.me.id)
        TextButton(onClick = { hub.panel("cancelEvent", item) }) {
            Text(localCopy("Cancel event"), color = danger)
        }
}
