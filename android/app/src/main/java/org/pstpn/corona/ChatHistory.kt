package org.pstpn.corona

import androidx.compose.runtime.*
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

enum class HistoryUpdate {
    Current,
    Older,
    Newer,
    Latest,
}

enum class MessageSource {
    Search,
    Quote,
}

data class MessageTarget(val id: Long, val source: MessageSource)

class ChatHistory {
    private val drafts = ChannelDrafts()
    val roomId
        get() = drafts.room

    val draft
        get() = drafts.current

    var messages by mutableStateOf(emptyList<Obj>())
        private set

    var hasEarlier by mutableStateOf(false)
        private set

    var target by mutableStateOf<MessageTarget?>(null)
    var newWhileReading by mutableStateOf(false)
        private set

    private var historyEnd by mutableStateOf<Long?>(null)
    val inArchive
        get() = historyEnd != null

    private var revision = 0

    fun selectRoom(id: Long) {
        if (id == roomId) return
        revision++
        drafts.switchTo(id)
        messages = emptyList()
        target = null
        historyEnd = null
        hasEarlier = false
        newWhileReading = false
    }

    fun clear() {
        selectRoom(0)
        drafts.clear()
    }

    // Only search can reopen a cached channel from another tab. A quote in
    // the current page can use the live list without an extra round trip.
    suspend fun reveal(client: Service, channel: String, destination: MessageTarget): Int {
        if (destination.source == MessageSource.Search) {
            load(client, channel, HistoryUpdate.Latest)
        }
        if (target != destination) return -1
        val index = messages.indexOfFirst { it.id == destination.id }
        if (index >= 0) return messages.lastIndex - index

        val page = client.api(channel + "/messages?before=" + (destination.id + 1))
        currentCoroutineContext().ensureActive()
        if (target != destination) return -1
        val rows = page.list("messages")
        check(rows.lastOrNull()?.id == destination.id) { localCopy("Message no longer available.") }
        revision++
        historyEnd = destination.id
        messages = rows
        hasEarlier = page.optBoolean("more")
        return 0
    }

    suspend fun load(client: Service, channel: String, update: HistoryUpdate) {
        if (roomId == 0L) return
        // New arrivals must not load the entire gap from an old quote to today.
        if (inArchive && update == HistoryUpdate.Newer) {
            newWhileReading = true
            return
        }
        val ticket = ++revision
        val cursor =
            when {
                update == HistoryUpdate.Older && messages.isNotEmpty() ->
                    "?before=" + messages.first().id
                update != HistoryUpdate.Latest && inArchive ->
                    "?before=" + (checkNotNull(historyEnd) + 1)
                update == HistoryUpdate.Newer && messages.isNotEmpty() ->
                    "?after=" + messages.last().id
                else -> ""
            }
        val page = client.api("$channel/messages$cursor")
        currentCoroutineContext().ensureActive()
        if (revision != ticket) return
        val rows = page.list("messages")
        val more = page.optBoolean("more")
        if (update == HistoryUpdate.Latest) {
            historyEnd = null
            newWhileReading = false
        }
        when {
            update == HistoryUpdate.Older -> {
                messages = rows + messages
                hasEarlier = more
            }
            update == HistoryUpdate.Newer && cursor.isNotEmpty() -> {
                messages = (messages + rows).distinctBy { it.id }
                if (more) load(client, channel, HistoryUpdate.Newer)
            }
            more && rows.isNotEmpty() && messages.any { it.id == rows.first().id } -> {
                messages = messages.takeWhile { it.id < rows.first().id } + rows
            }
            else -> {
                messages = rows
                hasEarlier = more
            }
        }
    }
}
