package org.pstpn.corona

import android.app.Application
import android.content.Intent
import androidx.compose.runtime.*
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal val Obj.callPath
    get() = "/spaces/" + optLong("space") + "/rooms/" + optLong("room") + "/call"
internal val Obj.offerId
    get() = optJSONObject("incoming")?.text("id").orEmpty()

internal class CallInbox(app: Application, private val hub: Hub) {
    private val phone = PhoneNotifications(app)
    private var timeout: Job? = null
    private var verifyRing: Job? = null
    private var answerId: String? = null
    private val updates = Mutex()
    var enabled by mutableStateOf(phone.enabled)
        private set

    var ringing by mutableStateOf(phone.ringing)
        private set

    var status by mutableStateOf(localCopy("Calls ring while Corona is open."))
    val deliveryStatus: String
        get() =
            when {
                hub.serverRings == false ->
                    localCopy("Others must join from Calls. Update the server to ring them.")
                !enabled && !ringing -> localCopy("Off")
                !PushTransport.available ->
                    localCopy("Only while open. This build has no Firebase support.")
                else -> status
            }

    var incoming by mutableStateOf<Obj?>(null)
        private set

    fun reset() {
        timeout?.cancel()
        answerId = null
        incoming = null
        phone.clear()
        enabled = false
        ringing = true
        status = localCopy("Calls ring while Corona is open.")
    }

    fun sync() {
        if (enabled) change(true, ringing)
    }

    fun change(allow: Boolean, sound: Boolean) {
        val client = hub.service ?: return
        hub.viewModelScope.launch {
            updates.withLock {
                if (hub.service !== client) return@withLock
                if (!allow && enabled) {
                    try {
                        phone.unregister(client)
                    } catch (_: Exception) {
                        status = localCopy("Could not save notification settings. Try again.")
                        return@withLock
                    }
                }
                if (hub.service !== client) return@withLock
                if (allow != enabled) phone.allow(allow)
                phone.setRinging(sound)
                enabled = allow
                ringing = sound
                if (!sound) incoming = null
                val remote = allow && runCatching { phone.register(client) }.getOrDefault(false)
                if (hub.service === client)
                    status =
                        when {
                            remote -> localCopy("Push notifications enabled")
                            allow && !client.origin.startsWith("https://") ->
                                localCopy("Only while open. Push needs an HTTPS server.")
                            allow ->
                                localCopy("Only while open. Check FCM on this device and server.")
                            sound -> localCopy("Calls ring while Corona is open.")
                            else -> localCopy("Off")
                        }
            }
        }
    }

    fun activity(event: Obj) {
        if (
            !enabled ||
                event.text("kind") !in setOf("message", "files", "events") ||
                event.optLong("actor") == 0L ||
                event.optLong("actor") == hub.me.id
        )
            return
        if (
            hub.space.id == event.optLong("space") &&
                hub.chatActive &&
                hub.rid == event.optLong("room")
        )
            return
        phone.activity(event)
    }

    fun tap(intent: Intent?) {
        val (route, answer) = phone.readTap(intent) ?: return
        if (hub.service == null) return
        if (hub.callTarget != null) return
        if (route.kind == "ring") {
            if (answer) answerId = route.id
            hub.run { hub.getCalls() }
        } else {
            val destination =
                when (route.kind) {
                    "files" -> Destination.Drive
                    "events" -> Destination.Events
                    else -> Destination.Chat
                }
            val label = hub.spaces.firstOrNull { it.id == route.space }?.name.orEmpty()
            val room = if (destination == Destination.Chat) route.room else null
            hub.switchTo(SpaceTarget(route.space, label, destination, room))
        }
    }

    fun cancelOffer(id: String) {
        if (id.isBlank()) return
        phone.dismiss(id)
        if (incoming?.offerId != id) return
        timeout?.cancel()
        incoming = null
    }

    fun offer(rooms: List<Obj>, now: Long) {
        timeout?.cancel()
        verifyRing?.cancel()
        val open =
            rooms.filter {
                it.offerId.isNotBlank() && it.getJSONObject("incoming").optLong("expires") > now
            }
        val answer = answerId
        answerId = null
        if (hub.callTarget != null || !ringing) {
            incoming = null
            return
        }
        val next = open.firstOrNull { it.offerId == answer } ?: open.firstOrNull()
        incoming = next
        if (next == null) return
        phone.dismiss(next.offerId)
        if (next.offerId == answer) {
            accept(next, "audio")
            return
        }
        verifyRing =
            hub.viewModelScope.launch {
                while (incoming?.offerId == next.offerId) {
                    delay(1500)
                    if (incoming?.offerId == next.offerId) hub.getCalls()
                }
            }
        val left = next.getJSONObject("incoming").optLong("expires") - now
        timeout =
            hub.viewModelScope.launch {
                delay(left.coerceIn(1L, 35000L))
                if (incoming?.offerId == next.offerId) {
                    incoming = null
                    hub.getCalls()
                }
            }
    }

    fun accept(room: Obj, mode: String) {
        if (hub.callTarget != null || room.offerId.isBlank() || incoming?.offerId != room.offerId)
            return
        hub.close()
        hub.searching = false
        timeout?.cancel()
        incoming = null
        hub.callTarget =
            CallTarget(room.callPath, room.text("label"), hub.client, mode, room.offerId)
    }

    fun decline(room: Obj) {
        if (hub.callTarget != null || room.offerId.isBlank() || incoming?.offerId != room.offerId)
            return
        val current = hub.client
        timeout?.cancel()
        incoming = null
        hub.run {
            try {
                current.api(
                    room.callPath,
                    "POST",
                    json("action" to "decline", "invite" to room.offerId),
                )
            } catch (e: ServiceError) {
                if (e.code != 410) throw e
            } finally {
                if (current === hub.service) hub.getCalls()
            }
        }
    }

    fun dismiss(item: Obj) {
        hub.run {
            hub.client.api(
                item.callPath,
                "POST",
                json("action" to "dismiss", "invite" to item.text("id")),
            )
            hub.getCalls()
        }
    }
}
