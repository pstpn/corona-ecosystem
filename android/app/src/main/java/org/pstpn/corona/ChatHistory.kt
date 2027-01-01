package org.pstpn.corona

import androidx.compose.runtime.*
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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
    private var movement = 0L

    fun userScrolled() {
        movement++
        following = false
    }

    class Anchor(val reading: ReadingPosition, val id: Long?, val offset: Int) {
        private val movement = reading.movement
        private val following = reading.following

        fun unchanged(current: ReadingPosition) =
            current === reading && current.movement == movement && current.following == following &&
                current.message == id && current.offset == offset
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
private fun messageBounds(id: Long) = "?after=${id - 1}&before=${id + 1}"

internal suspend fun Service.messageAt(channel: String, id: Long): Obj? =
    query("$channel/messages" + messageBounds(id)).list("messages").firstOrNull { it.id == id }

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

    // A delayed receipt can reach a reader who has since scrolled up. It
    // must not turn the jump control into a new-message alert by itself.
    internal fun hasIncomingAfter(previous: Long, account: Long): Boolean {
        for (index in messages.indices.reversed()) {
            val row = messages[index]
            if (row.id <= previous) break
            if (row.optLong("user") != account) return true
        }
        return false
    }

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
        // A watch update can beat the PATCH response, including a newer
        // revision of the same text from a second device.
        if (text != null && edited > 0 && (message(id)?.optLong("edited") ?: 0L) >= edited) return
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

    // A POST receipt is a real row, but it does not prove that the rows
    // before it were seen. Only a history page can advance the read cursor.
    private var pageTail by mutableLongStateOf(0L)
    private var catchingUp by mutableStateOf(false)
    internal val caughtUp
        get() = state == HistoryState.Ready && !inArchive && !catchingUp &&
            (messages.lastOrNull()?.id ?: 0L) <= pageTail

    // Paging backwards and following the tail are independent requests. Run
    // both, calculating each cursor from the last committed page. Switching
    // rooms immediately detaches the queue, even when returning to the same id.
    private var pages = Mutex()
    private var revision = 0

    fun selectRoom(id: Long, spaceId: Long = 0) {
        if (id == roomId && spaceId == drafts.space) return
        pages = Mutex()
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
        pageTail = 0
        catchingUp = false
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

    internal fun observeLatest(id: Long) {
        if (inArchive) {
            if (id > (reading.newest ?: historyEnd ?: 0L)) newWhileReading = true
        } else if (id > pageTail) catchingUp = true
    }

    // An edit or deletion may affect a loaded page far above the latest
    // sixty rows. Resolve the specific message, including quoted originals.
    internal suspend fun reconcile(id: Long, fetch: suspend () -> Obj?) {
        val queue = pages
        queue.withLock {
            if (queue !== pages || id <= 0L) return
            if (message(id) == null && draft.reply?.id != id && draft.edit?.id != id &&
                messages.none { it.optLong("reply") == id }
            ) return
            val fresh = try {
                fetch()
            } catch (failure: Exception) {
                if (queue !== pages) return
                throw failure
            }
            currentCoroutineContext().ensureActive()
            if (queue !== pages) return
            if (fresh == null) {
                confirmedChange(id, null)
                return
            }
            if (fresh.id != id || fresh.optLong("room") != roomId) return
            val edited = fresh.optLong("edited")
            confirmedChange(id, fresh.text("text"), edited)
        }
    }

    // Only search can reopen a cached channel from another tab. A quote in
    // the current page can use the live list without an extra round trip.
    suspend fun reveal(client: Service, channel: String, destination: MessageTarget): Int {
        val queue = pages
        if (destination.source == MessageSource.Search) {
            load(client, channel, HistoryUpdate.Latest) { target === destination }
        }
        return queue.withLock {
            if (queue !== pages || target !== destination) return -1
            val index = messages.binarySearchBy(destination.id) { it.id }
            if (index >= 0) return messages.lastIndex - index

            val page = client.query(channel + "/messages?before=" + (destination.id + 1))
            currentCoroutineContext().ensureActive()
            if (queue !== pages || target !== destination) return -1
            val rows = page.list("messages")
            check(rows.lastOrNull()?.id == destination.id) { localCopy("Message no longer available.") }
            if (!inArchive) reading.newest = messages.lastOrNull()?.id
            historyEnd = destination.id
            change = null
            messages = rows
            hasEarlier = page.optBoolean("more")
            0
        }
    }

    suspend fun load(
        client: Service,
        channel: String,
        update: HistoryUpdate,
        stillWanted: () -> Boolean = { true },
    ) {
        load(update, stillWanted) { cursor -> client.query("$channel/messages$cursor") }
    }

    internal suspend fun load(
        update: HistoryUpdate,
        stillWanted: () -> Boolean = { true },
        fetch: suspend (String) -> Obj,
    ) {
        if (roomId == 0L) return
        val queue = pages
        val oldest = messages.firstOrNull()?.id
        queue.withLock {
            if (queue !== pages || !stillWanted()) return
            if (update == HistoryUpdate.Older && (!hasEarlier || messages.firstOrNull()?.id != oldest))
                return
            do {
                val ticket = revision
                val more = loadPage(update, ticket, stillWanted, fetch)
                // A local write may commit during a read. Retry that page
                // against the new cursor instead of dropping the other rows.
            } while (queue === pages && (more || ticket != revision) && stillWanted())
        }
    }

    private suspend fun loadPage(
        update: HistoryUpdate,
        ticket: Int,
        stillWanted: () -> Boolean,
        fetch: suspend (String) -> Obj,
    ): Boolean {
        // New arrivals must not load the entire gap from an old quote to today.
        if (inArchive && update == HistoryUpdate.Newer) {
            newWhileReading = true
            return false
        }
        val reactionVersion = reactions.revision
        val after = pageTail
        val cursor =
            when {
                update == HistoryUpdate.Older && messages.isNotEmpty() ->
                    "?before=" + messages.first().id
                update != HistoryUpdate.Latest && inArchive ->
                    "?before=" + (checkNotNull(historyEnd) + 1)
                update == HistoryUpdate.Newer && after > 0L ->
                    "?after=$after"
                else -> ""
            }
        val initial = messages.isEmpty()
        val ready = state == HistoryState.Ready
        val previous = messages.lastOrNull()?.id
        if (initial && !ready) state = HistoryState.Loading
        var rows: List<Obj>
        var more: Boolean
        try {
            val page = fetch(cursor)
            currentCoroutineContext().ensureActive()
            if (ticket != revision) return false
            rows = page.list("messages")
            more = page.optBoolean("more")
            if (!stillWanted()) {
                if (inArchive && update == HistoryUpdate.Latest) newWhileReading = true
                return false
            }
            if (cursor.isEmpty() && target == null && update != HistoryUpdate.Latest && !inArchive) {
                // Refresh the page under the reader as well as the tail.
                // While the app was away older posts may have changed.
                val before = reading.pageBefore(rows.firstOrNull()?.id, more)
                if (before != null) {
                    val gap = rows.first().id > after
                    val end = if (gap && after > 0L) after + 1 else before
                    val older = fetch("?before=$end")
                    currentCoroutineContext().ensureActive()
                    if (ticket != revision) return false
                    val saved = older.list("messages")
                    if (gap && saved.isNotEmpty() && !reading.following && target == null) {
                        // Keep the mounted list anchored instead of loading
                        // every intervening page after a long interruption.
                        historyEnd = saved.last().id
                        newWhileReading = (reading.newest ?: previous ?: Long.MAX_VALUE) < rows.last().id
                        rows = saved
                        more = older.optBoolean("more")
                    } else if (!gap && !reading.following && target == null) {
                        val first = rows.first().id
                        val prefix = if (older.optBoolean("more") && saved.isNotEmpty())
                            messages.takeWhile { it.id < saved.first().id } else emptyList()
                        val middle = messages.filter { it.id >= end && it.id < first }
                        rows = prefix + saved + middle + rows
                        more = older.optBoolean("more") && (prefix.isEmpty() || hasEarlier)
                    }
                }
            }
        } catch (e: Exception) {
            if (ticket != revision) return false
            if (initial && e !is kotlinx.coroutines.CancellationException)
                state = HistoryState.Failed
            throw e
        }
        currentCoroutineContext().ensureActive()
        if (revision != ticket) return false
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
        val append = update == HistoryUpdate.Newer && cursor.isNotEmpty()
        when {
            update == HistoryUpdate.Older -> {
                messages = rows + messages
                hasEarlier = more
            }
            append -> {
                // Receipts beyond this page stay visible until the cursor
                // reaches them. The real rows replace their local echoes.
                val local = messages.takeLastWhile { it.id > after }
                pageTail = rows.lastOrNull()?.id ?: after
                catchingUp = more && pageTail > after
                if (rows.isNotEmpty() || local.isNotEmpty()) {
                    val pending = if (catchingUp) local.filter { it.id > pageTail } else emptyList()
                    messages = messages.dropLast(local.size) + rows + pending
                }
            }
            more && rows.isNotEmpty() && message(rows.first().id) != null -> {
                messages = messages.takeWhile { it.id < rows.first().id } + rows
            }
            else -> {
                messages = rows
                hasEarlier = more
            }
        }
        if (update != HistoryUpdate.Older && !append && !inArchive) {
            pageTail = rows.lastOrNull()?.id ?: 0L
            catchingUp = false
        }
        val newest = messages.lastOrNull()?.id
        var localEcho = false
        var departure: Long? = null
        if (draft.awaitingReceipt)
            for (post in rows) {
                val receipt = draft.receipt(post.optLong("user"), post.text("client")) ?: continue
                if (post.id == newest) {
                    localEcho = true
                    departure = receipt.departure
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
        val next = append && catchingUp
        val reply = draft.reply ?: return next
        if (reply.unavailable || ticket != revision) return next
        val original = rows.firstOrNull { it.id == reply.id }
        if (original != null) {
            draft.confirmReply(reply.id, original.asReply())
        } else if (update == HistoryUpdate.Current || update == HistoryUpdate.Latest) {
            val covered =
                !inArchive && (!more || rows.firstOrNull()?.let { it.id < reply.id } == true)
            val check = if (covered) null else
                fetch(messageBounds(reply.id)).list("messages").firstOrNull { it.id == reply.id }?.asReply()
            if (ticket == revision) draft.confirmReply(reply.id, check)
        }
        return next
    }
}
