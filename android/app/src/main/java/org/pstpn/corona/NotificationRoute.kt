package org.pstpn.corona

import java.util.UUID

/** An alert is a hint. Opening it still requires a current, authorized roster. */
internal data class NotificationRoute(
    val kind: String,
    val space: Long,
    val room: Long,
    val id: String,
    val expires: Long,
) {
    val path: String
        get() = "/spaces/$space/rooms/$room/call"

    companion object {
        fun parse(fields: Map<String, String>, device: String, now: Long): NotificationRoute? {
            if (device.isEmpty() || fields["device"] != device) return null
            val kind = fields["kind"] ?: return null
            val space = fields["space"]?.toLongOrNull() ?: return null
            val room = fields["room"]?.toLongOrNull() ?: return null
            val expires = fields["expires"]?.toLongOrNull() ?: return null
            val id = fields["id"].orEmpty()
            if (space <= 0 || room <= 0 || (kind != "end" && expires <= now)) return null
            when (kind) {
                "end",
                "ring" ->
                    if (runCatching { UUID.fromString(id).toString() }.getOrNull() != id)
                        return null
                "message",
                "files",
                "events" -> if (id.isNotEmpty()) return null
                else -> return null
            }
            return NotificationRoute(kind, space, room, id, expires)
        }
    }
}
