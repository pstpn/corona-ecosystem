package org.pstpn.corona

import androidx.compose.runtime.*
import java.util.UUID

data class Reply(val id: Long, val author: String, val text: String)

data class OutgoingMessage(
    val text: String,
    val replyId: Long,
    val clientId: String = UUID.randomUUID().toString(),
)

// Owned by the session, never written to Android saved state or the clipboard.
class MessageDraft {
    var text by mutableStateOf("")
    var reply by mutableStateOf<Reply?>(null)
    var sending by mutableStateOf(false)
        private set

    private var retry: OutgoingMessage? = null

    val empty
        get() = text.isEmpty() && reply == null && !sending

    val tooLong
        get() = text.trim().let { it.codePointCount(0, it.length) > 8_000 }

    val canSend
        get() = !sending && text.isNotBlank() && !tooLong

    fun startSend(): OutgoingMessage? {
        if (!canSend) return null
        val replyId = reply?.id ?: 0L
        val body = text.trim()
        val message =
            retry?.takeIf { it.text == body && it.replyId == replyId }
                ?: OutgoingMessage(body, replyId)
        retry = message
        sending = true
        return message
    }

    // A failed request may already have reached the server. Keep its client ID for a retry.
    fun finishSend(message: OutgoingMessage, delivered: Boolean) {
        if (retry != message) return
        sending = false
        if (!delivered) return
        retry = null
        if (text.trim() == message.text) text = ""
        if (reply?.id == message.replyId) reply = null
    }
}

class ChannelDrafts {
    private val saved = mutableMapOf<Long, MessageDraft>()
    var room by mutableLongStateOf(0L)
        private set

    var current by mutableStateOf(MessageDraft())
        private set

    fun switchTo(id: Long) {
        if (room == id) return
        if (room != 0L && !current.empty) saved[room] = current
        current = saved.remove(id) ?: MessageDraft()
        room = id
    }

    fun clear() {
        saved.clear()
        current = MessageDraft()
        room = 0L
    }
}
