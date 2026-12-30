package org.pstpn.corona

import androidx.compose.runtime.*
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray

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

internal enum class MessageChangeKind {
    Arrival,
    Edit,
    Removal,
}

internal class MessageChange(
    val id: Long,
    val kind: MessageChangeKind,
    val sent: Boolean = false,
    val departure: Long? = null,
)

// Only a single append to the current tail is an arrival. Reloading a
// snapshot, prepending a page or jumping from search must not replay it.
internal fun isSingleArrival(
    update: HistoryUpdate,
    ready: Boolean,
    previous: Long?,
    penultimate: Long?,
    newest: Long?,
) =
    ready &&
        (update == HistoryUpdate.Newer || update == HistoryUpdate.Current) &&
        newest != null &&
        newest > (previous ?: 0L) &&
        penultimate == previous

internal class ReadingPosition {
    var message: Long? = null
    var offset = 0
    var newest: Long? = null
    var following by mutableStateOf(true)
    var unread by mutableStateOf(false)

    class Anchor(val reading: ReadingPosition, val id: Long?, val offset: Int) {
        fun unchanged(current: ReadingPosition) =
            current === reading && current.message == id && current.offset == offset
    }

    fun anchor() = Anchor(this, message, offset)

    fun pageBefore(oldest: Long?, more: Boolean): Long? {
        val anchor = message ?: return null
        if (following || !more || oldest == null || oldest <= anchor) return null
        return anchor + 1
    }

    // Messages are oldest first. The list is reversed and a deleted anchor
    // falls back to the preceding message, or the oldest remaining one.
    inline fun <T> reverseIndex(rows: List<T>, id: (T) -> Long): Int {
        val anchor = message ?: return 0
        if (following || rows.isEmpty()) return 0
        return rows.lastIndex - rows.indexOfLast { id(it) <= anchor }.coerceAtLeast(0)
    }
}

internal enum class HistoryState {
    Loading,
    Ready,
    Failed,
}

internal fun Obj.asReply() = Reply(id, name, text("text"))

// A limited result set cannot tell us whether an older quote still exists.
// The server accepts both bounds and validates membership for every read.
internal suspend fun Service.messageAt(channel: String, id: Long): Obj? {
    val page = query("$channel/messages?after=${id - 1}&before=${id + 1}")
    return page.list("messages").firstOrNull { it.id == id }
}

internal suspend fun Service.original(channel: String, id: Long): Reply? =
    messageAt(channel, id)?.asReply()

class ChatHistory {
    private val drafts = ChannelDrafts()
    private val positions = mutableMapOf<ChannelAddress, ReadingPosition>()
    private val receipts = mutableStateMapOf<ChannelAddress, Long>()
    val roomId
        get() = drafts.room

    val draft
        get() = drafts.current

    var messages by mutableStateOf(emptyList<Obj>())
        private set

    internal var reactions by mutableStateOf(ReactionUpdates())
        private set

    internal fun message(id: Long): Obj? = messages.getOrNull(messages.binarySearchBy(id) { it.id })

    internal fun updateReactions(id: Long, values: Set<Reaction>) {
        val index = messages.binarySearchBy(id) { it.id }
        val current = messages.getOrNull(index) ?: return
        if (current.reactionSet() == values) return
        val items = JSONArray()
        values.forEach { items.put(json("user" to it.user, "emoji" to it.emoji)) }
        val updated = Obj(current.toString()).put("reactions", items)
        reactions.record(id)
        messages = messages.toMutableList().apply { set(index, updated) }
    }

    internal var change by mutableStateOf<MessageChange?>(null)
        private set

    internal fun finishMotion(motion: MessageChange) {
        if (change === motion) change = null
    }

    // Only the POST receipt can create a server row locally. The watch may
    // already have supplied it, and an older retry must never revive a row.
    internal fun accepted(id: Long, created: Long, author: Obj, send: PendingMessage) {
        if (inArchive || id <= (messages.lastOrNull()?.id ?: 0L)) return
        val message = send.message
        val confirmed =
            json(
                "id" to id,
                "client" to message.clientId,
                "room" to roomId,
                "user" to author.id,
                "name" to author.name,
                "created" to created,
                "text" to message.text,
                "reply" to message.replyId,
                "replyName" to send.quote?.author.orEmpty(),
                "replyText" to send.quote?.text.orEmpty(),
            )
        revision++
        messages = messages + confirmed
        state = HistoryState.Ready
        if (target == null && reading.following)
            change = MessageChange(id, MessageChangeKind.Arrival, sent = true, departure = send.departure)
    }

    // A successful write can affect an older page that the next refresh
    // won't cover. Update that row, its visible quotes and the draft together.
    internal fun confirmedChange(id: Long, text: String?, edited: Long = 0L) {
        revision++
        if (text == null) draft.edit?.takeIf { it.id == id }?.let(draft::finishEdit)
        messages = messages.mapNotNull { post ->
            when {
                post.id == id ->
                    if (text == null) null
                    else Obj(post.toString()).put("text", text).put("edited", edited)
                post.optLong("reply") == id ->
                    Obj(post.toString()).apply {
                        put("replyText", text.orEmpty())
                        if (text == null) put("replyName", "")
                    }
                else -> post
            }
        }
        draft.reply?.takeIf { it.id == id }?.let { reply ->
            draft.confirmReply(id, text?.let { reply.copy(text = it) })
        }
        val kind = if (text == null) MessageChangeKind.Removal else MessageChangeKind.Edit
        change = MessageChange(id, kind)
    }

    internal var state by mutableStateOf(HistoryState.Loading)
        private set

    internal var reading by mutableStateOf(ReadingPosition())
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

    fun selectRoom(id: Long, spaceId: Long = 0) {
        if (id == roomId && spaceId == drafts.space) return
        revision++
        if (roomId != 0L && !reading.following)
            positions[ChannelAddress(drafts.space, roomId)] = reading
        drafts.switchTo(id, spaceId)
        messages = emptyList()
        reactions = ReactionUpdates()
        change = null
        state = HistoryState.Loading
        reading = positions.remove(ChannelAddress(spaceId, id)) ?: ReadingPosition()
        target = null
        historyEnd = null
        hasEarlier = false
        newWhileReading = false
    }

    fun clear() {
        selectRoom(0)
        drafts.clear()
        positions.clear()
        receipts.clear()
    }

    internal fun retain(memberships: Set<Long>) {
        positions.keys.removeAll { it.space !in memberships }
        receipts.keys.removeAll { it.space !in memberships }
        drafts.retain(memberships)
    }

    internal fun readThrough(address: ChannelAddress): Long = receipts[address] ?: 0L

    internal fun acknowledge(address: ChannelAddress, message: Long) {
        if (message > readThrough(address)) receipts[address] = message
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

        val page = client.query(channel + "/messages?before=" + (destination.id + 1))
        currentCoroutineContext().ensureActive()
        if (target != destination) return -1
        val rows = page.list("messages")
        check(rows.lastOrNull()?.id == destination.id) { localCopy("Message no longer available.") }
        revision++
        historyEnd = destination.id
        change = null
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
        val reactionVersion = reactions.revision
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
        val initial = messages.isEmpty()
        val ready = state == HistoryState.Ready
        val previous = messages.lastOrNull()?.id
        if (initial && !ready) state = HistoryState.Loading
        var rows: List<Obj>
        var more: Boolean
        try {
            val page = client.query("$channel/messages$cursor")
            if (ticket != revision) return
            rows = page.list("messages")
            more = page.optBoolean("more")
            if (initial && target == null && update != HistoryUpdate.Latest && !inArchive) {
                // At most one extra page. Never fetch the gap from an old
                // reading position to the live conversation.
                val before = reading.pageBefore(rows.firstOrNull()?.id, more)
                if (before != null) {
                    val older = client.query("$channel/messages?before=$before")
                    currentCoroutineContext().ensureActive()
                    if (ticket != revision) return
                    val saved = older.list("messages")
                    if (saved.isNotEmpty()) {
                        historyEnd = saved.last().id
                        newWhileReading = (reading.newest ?: Long.MAX_VALUE) < rows.last().id
                        rows = saved
                        more = older.optBoolean("more")
                    }
                }
            }
        } catch (e: Exception) {
            if (ticket != revision) return
            if (initial && e !is kotlinx.coroutines.CancellationException)
                state = HistoryState.Failed
            throw e
        }
        currentCoroutineContext().ensureActive()
        if (revision != ticket) return
        // A slow page request must not revert a newer single-message update.
        if (reactionVersion != reactions.revision) {
            for (row in rows) {
                if (!reactions.newerThan(row.id, reactionVersion)) continue
                val latest = message(row.id) ?: continue
                row.put("reactions", latest.optJSONArray("reactions") ?: JSONArray())
            }
        }
        state = HistoryState.Ready
        if (update == HistoryUpdate.Latest) {
            historyEnd = null
            newWhileReading = false
            change = null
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
        if (ticket != revision) return
        val newest = messages.lastOrNull()?.id
        val pending = draft.pending
        var localEcho = false
        var departure: Long? = null
        if (draft.awaitingReceipt)
            for (post in rows) {
                if (
                    draft.acknowledge(post.optLong("user"), post.text("client")) &&
                        post.id == newest
                ) {
                    localEcho = true
                    if (pending?.matches(post.optLong("user"), post.text("client")) == true)
                        departure = pending.departure
                }
            }
        if (
            !inArchive &&
                target == null &&
                reading.following &&
                isSingleArrival(
                    update,
                    ready,
                    previous,
                    messages.getOrNull(messages.lastIndex - 1)?.id,
                    newest,
                )
        )
            change = MessageChange(
                checkNotNull(newest), MessageChangeKind.Arrival,
                sent = localEcho,
                departure = departure,
            )
        val reply = draft.reply ?: return
        if (reply.unavailable || ticket != revision) return
        val original = rows.firstOrNull { it.id == reply.id }
        if (original != null) {
            draft.confirmReply(reply.id, original.asReply())
        } else if (update == HistoryUpdate.Current || update == HistoryUpdate.Latest) {
            val covered =
                !inArchive && (!more || rows.firstOrNull()?.let { it.id < reply.id } == true)
            val check = if (covered) null else client.original(channel, reply.id)
            if (ticket == revision) draft.confirmReply(reply.id, check)
        }
    }
}
