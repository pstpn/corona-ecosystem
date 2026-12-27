package org.pstpn.corona

import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.runtime.*
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.IOException
import kotlinx.coroutines.*
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source

private val binaryType = "application/octet-stream".toMediaType()

internal enum class CallEntry {
    Open,
    Restore,
    Unavailable,
}

internal fun resolveCallEntry(active: String?, requested: String, paused: Boolean = false) =
    when {
        active == requested -> CallEntry.Restore
        active != null || paused -> CallEntry.Unavailable
        else -> CallEntry.Open
    }

class Hub(private val app: Application) : AndroidViewModel(app) {
    private val vault = Credentials(app)
    var service by mutableStateOf(vault.read())
        private set

    val client
        get() = service ?: error(localCopy("Sign in first."))

    internal val alerts = CallInbox(app, this)
    var calls by mutableStateOf(listOf<Obj>())
    var serverRings by mutableStateOf<Boolean?>(null)
        private set

    var missed by mutableStateOf(listOf<Obj>())
    private var rosterRevision = 0
    var spacesReady by mutableStateOf(false)
        private set

    var minimized by mutableStateOf(false)
    private var currentCall by mutableStateOf<CallTarget?>(null)
    var callTarget: CallTarget?
        get() = currentCall
        set(value) {
            // Only a second tap on the same room can reveal the existing WebView.
            if (value == null || currentCall == null) currentCall = value
            else if (callEntry(value.path) != CallEntry.Restore) return
            minimized = false
        }

    var searching by mutableStateOf(false)
    var me by mutableStateOf(Obj())
    var spaces by mutableStateOf(listOf<Obj>())
    var snapshot by mutableStateOf(Obj())
    val history = ChatHistory()
    val rid
        get() = history.roomId

    var tab by mutableStateOf(Destination.Spaces)
    var screen by mutableStateOf("")
    var selected by mutableStateOf(Obj())
    var problem by mutableStateOf("")
    var ticket by mutableStateOf("")
    var busy by mutableStateOf(false)
    var online by mutableStateOf(true)
    private var revision = 0
    private var lastGroupSync = 0L
    private var pendingSpace: Long? = null
    private var watch: Job? = null
    private var live: Call? = null
    val space
        get() = snapshot.optJSONObject("space") ?: Obj()

    val members
        get() = snapshot.list("members")

    val rooms
        get() = snapshot.list("rooms")

    val files
        get() = snapshot.list("files")

    val events
        get() = snapshot.list("events")

    val responses
        get() = snapshot.list("responses")

    val owner
        get() = me.id > 0 && me.id == space.optLong("owner")

    val direct
        get() = space.optLong("peer") > 0

    val paused
        get() = space.optInt("paused") == 1

    val path
        get() = "/spaces/" + space.id

    val channel
        get() = "$path/rooms/$rid"

    val room
        get() = rooms.firstOrNull { it.id == rid }

    private val local = app.getSharedPreferences("selection", 0)
    private val key
        get() = client.origin + "-" + me.id

    fun issue(e: Throwable) {
        if (e is CancellationException) return
        if (e is ServiceError && e.code == 401 && service != null) {
            forget()
            problem = localCopy("Sign in again to continue.")
            return
        }
        problem = e.message ?: localCopy("Please try again.")
    }

    fun run(action: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                action()
            } catch (e: Exception) {
                issue(e)
            }
        }
    }

    suspend fun signin(origin: String, kind: String, data: Obj) {
        val response = Service(origin).api("/$kind", "POST", data)
        val new = Service(origin, response.getString("token"))
        withContext(Dispatchers.IO) { vault.save(new) }
        me = response.getJSONObject("user")
        service = new
        begin()
    }

    suspend fun joinAfterSignIn(code: String, preview: InvitationPreview?) {
        val current = client
        val invitation = preview?.takeIf { it.code == code } ?: current.previewInvitation(code)
        if (current !== service) return
        val unavailable =
            localCopy("Signed in. Ask the owner for a new invitation to join this space.")
        checkNotNull(invitation) { unavailable }

        val memberships = current.api("/me").list("spaces")
        if (current !== service) return
        if (memberships.any { it.id == invitation.spaceId }) {
            reload(invitation.spaceId)
            return
        }
        val joined =
            try {
                current.api("/join", "POST", json("invite" to code)).id
            } catch (error: ServiceError) {
                if (error.code != 404 && error.code != 409) throw error
                if (current !== service) return
                reload(invitation.spaceId)
                check(spaces.any { it.id == invitation.spaceId }) { unavailable }
                return
            }
        if (current === service) reload(joined)
    }

    private fun forget() {
        stop()
        revision++
        pendingSpace = null
        spacesReady = false
        history.clear()
        lastRead.clear()
        rosterRevision++
        alerts.reset()
        missed = emptyList()
        vault.clear()
        calls = emptyList()
        serverRings = null
        callTarget = null
        searching = false
        service = null
        me = Obj()
        spaces = emptyList()
        snapshot = Obj()
        tab = Destination.Spaces
        screen = ""
        selected = Obj()
        ticket = ""
        online = true
    }

    fun logout() {
        val old = service
        forget()
        viewModelScope.launch { runCatching { old?.api("/logout", "POST") } }
    }

    private fun callPath(room: Obj) = "$path/rooms/" + room.id + "/call"

    internal fun callEntry(room: Obj) = resolveCallEntry(callTarget?.path, callPath(room), paused)

    internal fun callEntry(path: String) = resolveCallEntry(callTarget?.path, path)

    fun call(target: Obj, mode: String = "audio") {
        if (callTarget != null) {
            if (callEntry(target) == CallEntry.Restore) minimized = false
            return
        }
        if (paused) {
            problem = localCopy("Resume this conversation to call.")
            return
        }
        callTarget =
            CallTarget(
                callPath(target),
                if (direct) space.name else "#" + target.name,
                client,
                mode,
                calls
                    .firstOrNull {
                        it.optLong("space") == space.id && it.optLong("room") == target.id
                    }
                    ?.offerId
                    .orEmpty(),
            )
    }

    suspend fun getCalls() {
        val current = service ?: return
        val stamp = ++rosterRevision
        val result = runCatching { current.api("/calls") }.getOrNull() ?: return
        if (current !== service || stamp != rosterRevision) return
        calls = result.list("calls")
        serverRings = result.optBoolean("ringEnabled", result.has("missed"))
        missed = result.list("missed")
        alerts.offer(calls, result.optLong("now", System.currentTimeMillis()))
    }

    fun begin() {
        if (service == null || watch?.isActive == true) return
        val current = client
        alerts.sync()
        watch =
            viewModelScope.launch {
                var backoff = 1800L
                while (isActive && current === service) {
                    try {
                        reload()
                        val call = current.request("/watch")
                        live = call
                        withContext(Dispatchers.IO) {
                            call.execute().use { result ->
                                val source = current.body(result).source()
                                withContext(Dispatchers.Main) {
                                    online = true
                                    backoff = 1800L
                                }
                                while (isActive) {
                                    val line = source.readUtf8Line() ?: break
                                    if (!line.startsWith("data: ")) continue
                                    val evt = Obj(line.substring(6))
                                    withContext(Dispatchers.Main) {
                                        if (current !== service) return@withContext
                                        if (evt.has("endedInvite"))
                                            alerts.cancelOffer(evt.text("endedInvite"))
                                        alerts.activity(evt)
                                        if (evt.text("kind") in setOf("call", "ring", "ready"))
                                            getCalls()
                                        else if (
                                            evt.text("kind") == "message" &&
                                                evt.optLong("space") == space.id &&
                                                evt.optLong("room") == rid &&
                                                tab == Destination.Chat
                                        )
                                            refresh(HistoryUpdate.Newer)
                                        else reload()
                                    }
                                }
                            }
                        }
                    } catch (e: Exception) {
                        if (!isActive || current !== service) break
                        if (e is ServiceError && e.code == 401) {
                            issue(e)
                            return@launch
                        }
                        online = false
                    }
                    delay(backoff)
                    backoff = minOf(backoff * 17 / 10, 25000L)
                }
            }
    }

    fun stop() {
        watch?.cancel()
        live?.cancel()
        watch = null
        live = null
    }

    override fun onCleared() {
        stop()
    }

    suspend fun reload(target: Long = 0) {
        // A membership event can start a second reload before a join finishes.
        if (target != 0L) pendingSpace = target
        val stamp = ++revision
        val profile = client.api("/me")
        if (revision != stamp) return
        me = profile.getJSONObject("user")
        spaces = profile.list("spaces")
        val id = pendingSpace ?: space.id.takeIf { it != 0L } ?: local.getLong(key, 0)
        val new = spaces.firstOrNull { it.id == id } ?: spaces.firstOrNull()
        if (new == null) {
            spacesReady = true
            callTarget = null
            calls = emptyList()
            missed = emptyList()
            alerts.offer(emptyList(), 0)
            searching = false
            snapshot = Obj()
            history.selectRoom(0)
            pendingSpace = null
            screen = ""
            tab = Destination.Spaces
            return
        }
        val update = client.api("/spaces/" + new.id)
        if (stamp != revision) return
        if (new.id != space.id) screen = ""
        pendingSpace = null
        snapshot = update
        spacesReady = true
        lastGroupSync = android.os.SystemClock.elapsedRealtime()
        if (paused && callTarget?.path?.startsWith("$path/") == true) callTarget = null
        local.edit { putLong(key, new.id) }
        if (rooms.none { it.id == rid }) {
            val remembered = local.getLong("$key/room/" + new.id, 0)
            history.selectRoom(
                rooms.firstOrNull { it.id == remembered }?.id ?: rooms.firstOrNull()?.id ?: 0
            )
        }
        coroutineScope {
            launch { getCalls() }
            if (tab == Destination.Chat) refresh()
        }
    }

    suspend fun refresh(update: HistoryUpdate = HistoryUpdate.Current) {
        history.load(client, channel, update)
    }

    fun openTab(next: Destination) {
        tab = next
        if (next == Destination.Chat && history.target == null) run { refresh() }
        val stale = android.os.SystemClock.elapsedRealtime() - lastGroupSync > 30000L
        if (next == Destination.Spaces && (!online || stale || space.id == 0L)) run { reload() }
    }

    fun openRoom(id: Long, message: Long? = null) {
        if (rooms.none { it.id == id }) return
        local.edit { putLong("$key/room/" + space.id, id) }
        history.selectRoom(id)
        history.target = message?.let { MessageTarget(it, MessageSource.Search) }
        screen = ""
        tab = Destination.Chat
        if (message == null) run { refresh(HistoryUpdate.Latest) }
    }

    fun replyTo(post: Obj) {
        if (paused) return
        history.draft.reply = Reply(post.id, post.name, post.text("text"))
    }

    fun sendMessage(onSuccess: () -> Unit) {
        if (paused || room == null) return
        val draft = history.draft
        val message = draft.startSend() ?: return
        val sender = client
        val destination = channel
        run {
            var delivered = false
            try {
                sender.api(
                    "$destination/messages",
                    "POST",
                    json(
                        "text" to message.text,
                        "client" to message.clientId,
                        "reply" to message.replyId,
                    ),
                )
                delivered = true
            } finally {
                draft.finishSend(message, delivered)
            }
            if (service !== sender || history.draft !== draft || channel != destination) return@run
            refresh(if (history.inArchive) HistoryUpdate.Latest else HistoryUpdate.Newer)
            if (service === sender && channel == destination) onSuccess()
        }
    }

    suspend fun react(post: Obj, emoji: String) {
        val sender = client
        val destination = channel
        sender.api("$path/messages/" + post.id + "/react", "POST", json("emoji" to emoji))
        if (service === sender && channel == destination) refresh()
    }

    private val lastRead = mutableStateMapOf<Long, Long>()

    fun unread(room: Obj): Int {
        val acknowledged = lastRead[room.id] ?: return room.optInt("unread")
        return if (acknowledged >= room.optLong("latest")) 0 else room.optInt("unread")
    }

    suspend fun readThrough(message: Long) {
        if (
            history.inArchive ||
                history.target != null ||
                tab != Destination.Chat ||
                history.messages.lastOrNull()?.id != message
        )
            return
        val sender = client
        val roomId = rid
        if ((lastRead[roomId] ?: 0L) >= message) return
        sender.api("$channel/read", "POST", json("last" to message))
        if (service === sender) lastRead[roomId] = maxOf(lastRead[roomId] ?: 0L, message)
    }

    fun panel(name: String, item: Obj = Obj()) {
        selected = item
        screen = name
    }

    fun close() {
        screen = ""
        selected = Obj()
    }

    fun upload(uri: Uri) {
        val current = client
        val target = if (tab == Destination.Chat) rid else rooms.firstOrNull()?.id ?: 0
        val dest = "$path/files?room=$target"
        run {
            busy = true
            try {
                withContext(Dispatchers.IO) {
                    val resolver = app.contentResolver
                    var name = "attachment"
                    var length = -1L
                    resolver
                        .query(
                            uri,
                            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                            null,
                            null,
                            null,
                        )
                        ?.use {
                            if (it.moveToFirst()) {
                                name = it.getString(0) ?: "attachment"
                                if (!it.isNull(1)) length = it.getLong(1)
                            }
                        }
                    require(length <= 67108864) { localCopy("Choose a file up to 64 MB.") }
                    val fileBody =
                        object : RequestBody() {
                            override fun contentType() = binaryType

                            override fun contentLength() = length

                            override fun writeTo(sink: BufferedSink) {
                                val stream =
                                    resolver.openInputStream(uri)
                                        ?: throw IOException(localCopy("Cannot read the file."))
                                stream.source().use { sink.writeAll(it) }
                            }
                        }
                    current
                        .request(dest + "&name=" + Uri.encode(name), "POST", fileBody)
                        .execute()
                        .use { current.body(it).close() }
                }
                reload()
            } finally {
                busy = false
            }
        }
    }

    fun download(uri: Uri, url: String) {
        val current = client
        run {
            busy = true
            try {
                withContext(Dispatchers.IO) {
                    current.request(url).execute().use { r ->
                        val source = current.body(r)
                        val dest =
                            app.contentResolver.openOutputStream(uri)
                                ?: throw IOException(localCopy("Cannot save the file."))
                        dest.use { source.byteStream().copyTo(it) }
                    }
                }
            } finally {
                busy = false
            }
        }
    }
}
