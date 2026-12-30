package org.pstpn.corona

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.runtime.*
import java.time.LocalDate

internal enum class FileFilter(val label: String) {
    All("All files"),
    Photos("Photos"),
    Videos("Videos"),
}

// Activity-owned, scoped to one signed-in session. No search terms or
// positions are persisted to the device or shared between accounts.
internal class WorkspacePlaces {
    private val spaces = mutableMapOf<Long, WorkspacePlace>()

    operator fun get(id: Long) = spaces.getOrPut(id) { WorkspacePlace() }

    fun retain(memberships: Set<Long>) {
        spaces.keys.retainAll(memberships)
    }
}

internal class WorkspacePlace {
    val overview by lazy { LazyListState() }
    val files by lazy { LazyGridState() }
    val events by lazy { LazyListState() }
    val calls by lazy { LazyListState() }
    var callRoom by mutableLongStateOf(0L)
    var fileQuery by mutableStateOf("")
    var fileFilter by mutableStateOf(FileFilter.All)
    var day by mutableStateOf<LocalDate?>(null)
    var past by mutableStateOf(false)

    fun selectedCallRoom(hub: Hub): Obj? =
        hub.rooms.find { it.id == callRoom } ?: hub.room ?: hub.rooms.firstOrNull()

    fun resetFiles() {
        fileQuery = ""
        fileFilter = FileFilter.All
    }

    fun resetEvents() {
        day = null
        past = false
    }

    fun returnToTop(tab: Destination) {
        when (tab) {
            Destination.Drive -> files.requestScrollToItem(0)
            Destination.Events -> events.requestScrollToItem(0)
            Destination.Spaces -> overview.requestScrollToItem(0)
            Destination.Calls -> calls.requestScrollToItem(0)
            Destination.Chat -> Unit
        }
    }
}

internal fun onEventDay(start: Long, end: Long, first: Long, next: Long) =
    start < next && end > first

// The list and the detail sheet can both change the same RSVP. Keep one
// write in flight per event and send only the last choice made meanwhile.
internal class EventVotes {
    private data class Event(val space: Long, val id: Long)

    private class Choice(status: String) {
        var latest by mutableStateOf(status)
    }

    private val requests = mutableStateMapOf<Event, Choice>()

    fun pending(space: Long, event: Long) = requests[Event(space, event)]?.latest

    fun clear() = requests.clear()

    suspend fun choose(space: Long, event: Long, status: String, send: suspend (String) -> Unit) {
        val key = Event(space, event)
        requests[key]?.let {
            it.latest = status
            return
        }
        val choice = Choice(status)
        requests[key] = choice
        try {
            while (requests[key] === choice) {
                val next = choice.latest
                send(next)
                if (choice.latest == next) return
            }
        } finally {
            if (requests[key] === choice) requests.remove(key)
        }
    }
}
