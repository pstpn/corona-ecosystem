package org.pstpn.corona

import androidx.compose.runtime.*
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

data class Reply(
    val id: Long,
    val author: String,
    val text: String,
    val unavailable: Boolean = false,
)

data class OutgoingMessage(
    val text: String,
    val replyId: Long,
    val clientId: String = UUID.randomUUID().toString(),
)

// Older servers can acknowledge just the id. A supplied identity must
// agree with this request before it can create a local message.
internal fun Obj.confirms(message: OutgoingMessage, author: Long, room: Long): Boolean =
    id > 0L && (isNull("client") || text("client") == message.clientId) &&
        (!has("user") || optLong("user") == author) && (!has("room") || optLong("room") == room)

internal data class MessageRights(val edit: Boolean, val remove: Boolean)

internal fun messageRights(
    account: Long,
    author: Long,
    owner: Boolean,
    source: String?,
    text: String,
    paused: Boolean = false,
): MessageRights {
    val mine = account > 0 && author == account
    return MessageRights(
        edit = mine && !paused && source.isNullOrEmpty() && text.isNotBlank(),
        remove = mine || account > 0 && owner,
    )
}

internal fun Hub.rights(post: Obj) =
    messageRights(
        me.id,
        post.optLong("user"),
        owner,
        post.text("source"),
        post.text("text"),
        paused,
    )

internal fun exceedsMessageLimit(input: String) =
    input.trim().let { it.codePointCount(0, it.length) > 8_000 }

internal class MessageEdit(val id: Long, val original: String, val previousEdit: Long) {
    var text by mutableStateOf(original)
    var saving by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    val canSave
        get() =
            !saving && text.isNotBlank() && text.trim() != original.trim() &&
                !exceedsMessageLimit(text)

    suspend fun save(
        eligible: () -> Boolean,
        current: suspend () -> String?,
        submit: suspend (String) -> Unit,
    ): Boolean {
        if (!canSave || !eligible()) return false
        val body = text.trim()
        saving = true
        error = null
        try {
            val actual = current()
            if (!eligible() || text.trim() != body) return false
            // A previous PATCH can have succeeded despite a lost response.
            if (actual == body) return true
            if (actual != original) {
                error =
                    if (actual == null) "Message no longer available."
                    else "Message changed. Reopen it to edit."
                return false
            }
            submit(body)
            return true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (failure is ServiceError && failure.code == 401) throw failure
            error =
                when ((failure as? ServiceError)?.code) {
                    409 -> "Message changed. Reopen it to edit."
                    404 -> "Message no longer available."
                    else -> "Save failed"
                }
            return false
        } finally {
            saving = false
        }
    }
}

internal class PendingMessage(
    val message: OutgoingMessage,
    val raw: String,
    val quote: Reply?,
    val author: Long,
    val after: Long,
    val retrying: Boolean = false,
) {
    val turn = CompletableDeferred<Boolean>()
    var confirmed = false
    var submitted by mutableStateOf(false)
    var problem by mutableStateOf<String?>(null)
    // Let an early receipt continue the pending bubble's one entrance.
    var departure: Long? = null

    fun matches(user: Long, client: String) =
        author > 0L && author == user && client.isNotEmpty() && client == message.clientId

    // A legacy echo can suppress just the matching preview. It never counts
    // as a receipt because another device can send identical text.
    fun legacyEcho(post: Obj): Boolean =
        submitted && post.id > after && post.optLong("user") == author &&
            post.text("client").isEmpty() && post.text("source").isEmpty() &&
            post.text("text") == message.text && post.optLong("reply") == message.replyId
}

// The normal draft and editor are independent, including during a room switch.
// Neither text nor client IDs enter saved state.
class MessageDraft {
    private var restored by mutableStateOf<PendingMessage?>(null)
    private var body by mutableStateOf("")
    private var quote by mutableStateOf<Reply?>(null)

    // A user can erase a restored message and type the same words again.
    // A late receipt must not erase that new draft.
    var text: String
        get() = body
        set(value) {
            if (value != body) restored = null
            body = value
        }

    var reply: Reply?
        get() = quote
        set(value) {
            if (value?.id != quote?.id) restored = null
            quote = value
        }

    var focusReply by mutableStateOf(false)
    internal var edit by mutableStateOf<MessageEdit?>(null)
        private set
    private val queue = mutableStateListOf<PendingMessage>()
    private val failures = mutableStateListOf<PendingMessage>()

    internal val pending get() = queue.firstOrNull()
    internal val queued get() = queue.toList()
    internal val failed get() = failures.toList()

    internal fun localRows(posts: List<Obj>): List<PendingMessage> {
        if (queue.isEmpty() && failures.isEmpty()) return emptyList()
        val head = pending
        val echo = head != null && head.submitted &&
            posts.asReversed().asSequence().takeWhile { it.id > head.after }.any(head::legacyEcho)
        val outgoing = if (echo) queued.drop(1) else queued
        return (failed + outgoing).asReversed()
    }

    internal fun canRetry(send: PendingMessage) =
        edit == null && send in failures && !alreadyQueued(send.message.text, send.message.replyId)

    val sending
        get() = queue.isNotEmpty()

    val empty
        get() = text.isEmpty() && reply == null && !sending && edit == null && failures.isEmpty()

    val tooLong
        get() = exceedsMessageLimit(edit?.text ?: text)

    val canSend
        get() =
            edit == null && reply?.unavailable != true && text.isNotBlank() && !tooLong &&
                !alreadyQueued(text.trim(), reply?.id ?: 0L)

    private fun alreadyQueued(body: String, replyId: Long) =
        queue.any { it.message.text == body && it.message.replyId == replyId }

    // Typing a caption keeps its quote in the draft. An empty reply can
    // be completed with a recording or a file in the same conversation.
    internal val mediaReply
        get() = if (edit == null && text.isBlank()) reply else null

    internal val canRecord
        get() = edit == null && !sending && reply?.unavailable != true && text.isBlank()

    fun confirmAttachment(replyId: Long?) {
        if (replyId != null && mediaReply?.id == replyId) reply = null
    }

    internal val failure get() = failures.lastOrNull()

    internal val awaitingReceipt
        get() = sending || failures.isNotEmpty() || restored?.problem == "Delivery not confirmed"

    internal fun inComposer(send: PendingMessage) = restored === send && unchanged(send)

    internal fun detachMissingReply(send: PendingMessage) {
        val index = failures.indexOf(send)
        if (index < 0 || send.problem != "That reply is no longer available.") return
        val plain = OutgoingMessage(send.message.text, 0)
        failures[index] = PendingMessage(plain, send.raw, null, send.author, send.after)
            .apply { problem = "Not sent" }
    }

    private fun unchanged(send: PendingMessage) =
        text.trim() == send.message.text && (reply?.id ?: 0L) == send.message.replyId

    internal fun beginEdit(id: Long, original: String, previousEdit: Long = 0L): Boolean {
        if (edit != null || id <= 0L || original.isBlank()) return false
        edit = MessageEdit(id, original, previousEdit)
        focusReply = true
        return true
    }

    internal fun finishEdit(editor: MessageEdit) {
        if (edit === editor) edit = null
    }

    internal fun dismissFailure(failed: PendingMessage) {
        failures.remove(failed)
    }

    // Only the server echo for this account and this client ID can settle an
    // uncertain write. Equal text in another message is not a receipt.
    internal fun acknowledge(user: Long, client: String): Boolean = receipt(user, client) != null

    internal fun receipt(user: Long, client: String): PendingMessage? {
        if (client.isEmpty()) return null
        val active = queue.firstOrNull { (it.submitted || it.retrying) && it.matches(user, client) }
        if (active != null) {
            active.confirmed = true
            finishSend(active.message, delivered = true)
            return active
        }
        val failed = failures.firstOrNull { it.matches(user, client) }
            ?: restored?.takeIf { it.matches(user, client) } ?: return null
        failures.remove(failed)
        if (restored === failed) {
            if (unchanged(failed)) {
                text = ""
                reply = null
            }
            restored = null
        }
        return failed
    }

    // A reply outside a page of history is not a deletion. Call this only
    // for a page that covers the original, or an exact lookup by message ID.
    fun confirmReply(id: Long, original: Reply?) {
        val current = reply ?: return
        if (current.id != id || original != null && original.id != id) return
        reply = original ?: current.copy(text = "", unavailable = true)
    }

    // A caller using the synchronous start/finish pair takes ownership
    // immediately. The asynchronous path waits for its turn below.
    fun startSend(): OutgoingMessage? =
        if (sending) null else startSend(0L, 0L, null)?.also { it.submitted = true }?.message

    private fun startSend(author: Long, after: Long, retry: PendingMessage?): PendingMessage? {
        if (edit != null) return null
        if (retry != null && (failures.none { it === retry } || retry.author != author)) return null
        if (retry == null && !canSend) return null
        val saved = restored?.takeIf { it.author == author && unchanged(it) } ?: failures.firstOrNull {
            it.author == author && it.problem == "Delivery not confirmed" && unchanged(it)
        }
        val pick = retry ?: saved
        val separate = retry?.takeUnless { it === restored && unchanged(it) }
        val quote = if (separate == null) reply else separate.quote
        if (quote?.unavailable == true) return null
        val raw = separate?.raw ?: text
        val message = pick?.message?.copy() ?: OutgoingMessage(raw.trim(), quote?.id ?: 0L)
        if (alreadyQueued(message.text, message.replyId)) return null
        val send = PendingMessage(message, raw, quote, author, after, retrying = pick != null)
        if (pick != null) failures.remove(pick)
        if (separate == null) {
            restored = null
            text = ""
            reply = null
            focusReply = false
        }
        queue.add(send)
        if (pending === send) send.turn.complete(true)
        return send
    }

    // Capture the text and its quote together, before the first suspension.
    // Exactly one request owns the head. A matching watch receipt can advance
    // it even if the corresponding HTTP response has yet to arrive.
    internal suspend fun sendIfCurrent(
        eligible: () -> Boolean,
        original: suspend (Long) -> Reply?,
        author: Long = 0L,
        after: Long = 0L,
        retry: PendingMessage? = null,
        onQueued: (PendingMessage) -> Unit = {},
        submit: suspend (OutgoingMessage) -> Unit,
    ): Boolean {
        if (!eligible()) return false
        val send = startSend(author, after, retry) ?: return false
        val message = send.message
        var delivered = false
        var missing = false
        try {
            onQueued(send)
            if (!send.turn.await() || pending !== send) return send.confirmed
            currentCoroutineContext().ensureActive()
            if (!eligible()) return false
            if (message.replyId != 0L) {
                val found = original(message.replyId)
                if (pending !== send) return send.confirmed
                missing = found == null || found.id != message.replyId || found.unavailable
                if (missing || !eligible()) return false
            }
            currentCoroutineContext().ensureActive()
            send.submitted = true
            submit(message)
            delivered = true
            return true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val code = (error as? ServiceError)?.code
            if (pending !== send && code != 401) return send.confirmed
            if (code == 401 || code == 403 || code == 404 || code == 409)
                interruptWaiting(rejected = send)
            if (code == 401) throw error
            missing = message.replyId != 0L && error is ServiceError &&
                error.message == localCopy("That reply is no longer available.")
            if (!missing)
                send.problem =
                    if (send.submitted && (code == null || code >= 500)) "Delivery not confirmed"
                    else "Not sent"
            return false
        } finally {
            if (!delivered && !missing && !send.confirmed && send.problem == null)
                send.problem = if (send.submitted) "Delivery not confirmed" else "Not sent"
            finishSend(message, delivered, missing)
        }
    }

    // A queued request cannot resume after a room change, even if the user
    // returns before an earlier POST completes. Only an explicit retry can
    // submit these rows again.
    internal fun interruptWaiting(rejected: PendingMessage? = null) {
        val removed = queue.filter { !it.submitted || it === rejected }
        if (removed.isEmpty()) return
        queue.removeAll(removed.toSet())
        for (send in removed) {
            send.problem = "Not sent"
            preserve(send, missing = false, restore = removed.size == 1 && queue.isEmpty())
            send.turn.complete(false)
        }
    }

    fun finishSend(message: OutgoingMessage, delivered: Boolean, missing: Boolean = false) {
        val send = queue.firstOrNull { it.message === message } ?: return
        queue.remove(send)
        if (!delivered) preserve(send, missing, restore = queue.isEmpty())
        send.turn.complete(false)
        pending?.turn?.complete(true)
    }

    private fun preserve(send: PendingMessage, missing: Boolean, restore: Boolean) {
        // Never attach an old quote to a new draft or hide a later queued text.
        if (restore && text.isEmpty() && reply == null && edit == null) {
            text = send.raw
            reply = send.quote
            if (missing) {
                confirmReply(send.message.replyId, null)
                return
            }
            restored = send
        }
        if (missing) send.problem = "That reply is no longer available."
        if (send.problem != null || restored !== send) failures.add(send)
    }
}

internal data class ChannelAddress(val space: Long, val room: Long)

class ChannelDrafts {
    private val saved = mutableMapOf<ChannelAddress, MessageDraft>()
    var space by mutableLongStateOf(0L)
        private set

    var room by mutableLongStateOf(0L)
        private set

    var current by mutableStateOf(MessageDraft())
        private set

    fun switchTo(id: Long, spaceId: Long = 0) {
        if (room == id && space == spaceId) return
        current.interruptWaiting()
        if (room != 0L && !current.empty) saved[ChannelAddress(space, room)] = current
        current = saved.remove(ChannelAddress(spaceId, id)) ?: MessageDraft()
        room = id
        space = spaceId
    }

    internal fun retain(memberships: Set<Long>) {
        saved.keys.removeAll { it.space !in memberships }
    }

    fun clear() {
        current.interruptWaiting()
        saved.clear()
        current = MessageDraft()
        room = 0L
        space = 0L
    }
}
