package org.pstpn.corona

import androidx.compose.runtime.*
import java.util.UUID
import kotlinx.coroutines.CancellationException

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
    val fromComposer: Boolean = true,
) {
    var submitted by mutableStateOf(false)
    var problem: String? = null
    // Let an early receipt continue the pending bubble's one entrance.
    var departure: Long? = null

    fun matches(user: Long, client: String) =
        author > 0L && author == user && client.isNotEmpty() && client == message.clientId
}

// The normal draft and editor are independent, including during a room switch.
// Neither text nor client IDs enter saved state.
class MessageDraft {
    var text by mutableStateOf("")
    var reply by mutableStateOf<Reply?>(null)
    var focusReply by mutableStateOf(false)
    internal var edit by mutableStateOf<MessageEdit?>(null)
        private set
    internal var pending by mutableStateOf<PendingMessage?>(null)
        private set

    private val failures = mutableStateListOf<PendingMessage>()
    private var restored by mutableStateOf<PendingMessage?>(null)

    val sending
        get() = pending != null

    val empty
        get() = text.isEmpty() && reply == null && !sending && edit == null && failures.isEmpty()

    val tooLong
        get() = exceedsMessageLimit(edit?.text ?: text)

    val canSend
        get() =
            edit == null && !sending && reply?.unavailable != true &&
                text.isNotBlank() && !tooLong

    // An uploaded voice file has no message-reply field. Keep the quote
    // attached to the text draft until its author explicitly cancels it.
    internal val canRecord
        get() = edit == null && !sending && reply == null && text.isBlank()

    internal val failure
        get() = failures.lastOrNull { it !== restored || unchanged(it) }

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
    internal fun acknowledge(user: Long, client: String): Boolean {
        if (client.isEmpty()) return false
        val active = pending?.takeIf { it.matches(user, client) }
        val failed =
            failures.firstOrNull { it.matches(user, client) }
                ?: restored?.takeIf { it.matches(user, client) }
        if (active == null && failed == null) return false
        if (active != null) {
            if (!active.submitted && active.fromComposer && unchanged(active)) {
                text = ""
                reply = null
            }
            pending = null
        }
        if (failed != null) {
            failures.remove(failed)
            if (restored === failed) {
                if (unchanged(failed)) {
                    text = ""
                    reply = null
                }
                restored = null
            }
        }
        return true
    }

    // A reply outside a page of history is not a deletion. Call this only
    // for a page that covers the original, or an exact lookup by message ID.
    fun confirmReply(id: Long, original: Reply?) {
        val current = reply ?: return
        if (current.id != id || original != null && original.id != id) return
        reply = original ?: current.copy(text = "", unavailable = true)
    }

    fun startSend(): OutgoingMessage? = startSend(0L, 0L, null)?.message

    private fun startSend(author: Long, after: Long, retry: PendingMessage?): PendingMessage? {
        if (sending || edit != null) return null
        if (retry != null && failures.none { it === retry }) return null
        if (retry == null && !canSend) return null
        val saved = restored?.takeIf(::unchanged)
        val pick = retry ?: saved
        val consume = retry == null || retry === saved
        val quote = if (consume) reply else retry.quote
        if (quote?.unavailable == true) return null
        val raw = if (consume) text else retry.raw
        val message = pick?.message?.copy() ?: OutgoingMessage(raw.trim(), quote?.id ?: 0L)
        val send = PendingMessage(message, raw, quote, author, after, consume)
        if (pick != null) failures.remove(pick)
        if (consume) {
            restored?.let { failures.remove(it) }
            restored = null
        }
        pending = send
        return send
    }

    internal suspend fun sendIfCurrent(
        eligible: () -> Boolean,
        original: suspend (Long) -> Reply?,
        author: Long = 0L,
        after: Long = 0L,
        retry: PendingMessage? = null,
        submit: suspend (OutgoingMessage) -> Unit,
    ): Boolean {
        if (!eligible()) return false
        val send = startSend(author, after, retry) ?: return false
        val message = send.message
        var delivered = false
        var missing = false
        try {
            if (message.replyId != 0L) {
                val found = original(message.replyId)
                missing = found?.id != message.replyId
                if (
                    missing ||
                        pending !== send ||
                        edit != null ||
                        !eligible() ||
                        send.fromComposer && (!unchanged(send) || reply?.unavailable == true)
                )
                    return false
            }
            // Until the quote is validated the user can still change their
            // text or dismiss the reply. Clear only when issuing the POST.
            if (send.fromComposer) {
                text = ""
                reply = null
            }
            send.submitted = true
            submit(message)
            delivered = true
            return true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (error is ServiceError && error.code == 401) throw error
            if (pending !== send) return true
            missing =
                message.replyId != 0L &&
                    error is ServiceError &&
                    error.message == localCopy("That reply is no longer available.")
            if (!missing)
                send.problem =
                    if (send.submitted && (error !is ServiceError || error.code >= 500))
                        "Delivery not confirmed"
                    else "Not sent"
            return false
        } finally {
            finishSend(message, delivered, missing)
        }
    }

    fun finishSend(message: OutgoingMessage, delivered: Boolean, missing: Boolean = false) {
        val send = pending?.takeIf { it.message === message } ?: return
        pending = null
        if (!send.submitted && send.fromComposer) {
            if (missing) {
                confirmReply(message.replyId, null)
                return
            }
            if (!unchanged(send)) return
            if (delivered) {
                text = ""
                reply = null
            } else {
                restored = send
                if (send.problem != null) failures.add(send)
            }
            return
        }
        if (delivered) return
        // New typing belongs to the next message and always takes priority.
        if (text.isEmpty() && reply == null) {
            text = send.raw
            reply = send.quote
            if (missing) {
                confirmReply(message.replyId, null)
                return
            }
            restored = send
        }
        if (send.problem != null || restored !== send) {
            if (missing) send.problem = "That reply is no longer available."
            failures.add(send)
        }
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
        if (room != 0L && !current.empty) saved[ChannelAddress(space, room)] = current
        current = saved.remove(ChannelAddress(spaceId, id)) ?: MessageDraft()
        room = id
        space = spaceId
    }

    internal fun retain(memberships: Set<Long>) {
        saved.keys.removeAll { it.space !in memberships }
    }

    fun clear() {
        saved.clear()
        current = MessageDraft()
        room = 0L
        space = 0L
    }
}
