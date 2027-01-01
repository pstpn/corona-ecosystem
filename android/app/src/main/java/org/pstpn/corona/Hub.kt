package org.pstpn.corona

import android.app.Application
import android.net.Uri
import androidx.compose.runtime.*
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.IOException
import kotlinx.coroutines.*
import okhttp3.Call

internal enum class CallEntry {
    Open,
    Restore,
    Unavailable,
}

internal fun resolveCallEntry(
    active: String?,
    requested: String,
    paused: Boolean = false,
    switching: Boolean = false,
) =
    when {
        active == requested -> CallEntry.Restore
        active != null || paused || switching -> CallEntry.Unavailable
        else -> CallEntry.Open
    }

internal fun activeDestination(
    tab: Destination,
    covered: Boolean,
    inCall: Boolean,
    minimized: Boolean,
): Destination? = tab.takeUnless { covered || inCall && !minimized }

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
            if (value == null) currentCall = null
            else
                when (callEntry(value.path)) {
                    CallEntry.Unavailable -> return
                    CallEntry.Open -> currentCall = value
                    CallEntry.Restore -> Unit
                }
            minimized = false
        }

    var searching by mutableStateOf(false)
    var me by mutableStateOf(Obj())
    var spaces by mutableStateOf(listOf<Obj>())
    var snapshot by mutableStateOf(Obj())
        private set

    val history = ChatHistory()
    internal val votes = EventVotes()
    val rid
        get() = history.roomId

    var tab by mutableStateOf(Destination.Spaces)
    var screen by mutableStateOf("")
    var selected by mutableStateOf(Obj())
    var problem by mutableStateOf("")
    var ticket by mutableStateOf("")
    var busy by mutableStateOf(false)
    var online by mutableStateOf(true)
        private set

    var retrying by mutableStateOf(false)
        private set

    internal val navigation = SpaceNavigation()
    var previousSpace by mutableLongStateOf(0L)
        private set

    private var lastGroupSync = 0L
    private var watch: Job? = null
    private var live: Call? = null
    val space
        get() = snapshot.optJSONObject("space") ?: Obj()

    // The host replaces the snapshot as a whole. Decode each list once,
    // even when a composer, badge and multiple visible rows read it.
    val members by derivedStateOf { snapshot.list("members") }
    val rooms by derivedStateOf { snapshot.list("rooms") }
    val files by derivedStateOf { snapshot.list("files") }
    val events by derivedStateOf { snapshot.list("events") }
    val responses by derivedStateOf { snapshot.list("responses") }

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

    internal var foreground by mutableStateOf(false)
    internal var cinemaVisible by mutableStateOf(false)

    private val visibleTab
        get() =
            activeDestination(
                tab,
                cinemaVisible ||
                    screen.isNotEmpty() ||
                    searching ||
                    problem.isNotEmpty() ||
                    navigation.pending != null,
                callTarget != null,
                minimized,
            )

    internal val chatActive
        get() = foreground && alerts.incoming == null && attachment == null && visibleTab == Destination.Chat

    internal var attachment by mutableStateOf<AttachmentChoice?>(null)
        private set

    private val fileTarget: UploadTarget?
        get() {
            val current = service ?: return null
            if (paused) return null
            val source = visibleTab ?: return null
            val target =
                when (source) {
                    Destination.Chat -> room?.id
                    Destination.Drive -> rooms.firstOrNull()?.id
                    else -> null
                } ?: return null
            if (target <= 0) return null
            return UploadTarget(
                current,
                source,
                "$path/files?room=$target",
                navigation.addressVersion,
            )
        }

    internal val uploadDestination: UploadTarget?
        get() = if (!online || busy || attachment != null) null else fileTarget

    internal fun chooseAttachment(target: UploadTarget) {
        if (!foreground || target != uploadDestination) return
        val quote = if (target.source == Destination.Chat) history.draft.mediaReply else null
        if (quote?.unavailable != true) attachment = AttachmentChoice(target, replyId = quote?.id)
    }

    internal fun recordVoice(target: UploadTarget) {
        if (chatActive && callTarget == null && target.source == Destination.Chat &&
            target == uploadDestination && history.draft.canRecord
        ) attachment = AttachmentChoice(target, voice = true, replyId = history.draft.mediaReply?.id)
    }

    internal fun matchesAttachment(choice: AttachmentChoice) =
        attachment === choice && choice.target == fileTarget

    internal fun dismissAttachment(choice: AttachmentChoice) {
        choice.close()
        if (attachment === choice) attachment = null
    }

    val room by derivedStateOf {
        val selected = rid
        rooms.firstOrNull { it.id == selected }
    }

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
        problem =
            if (e is IOException && e !is ServiceError)
                localCopy("Connection interrupted. Check your server and try again.")
            else e.message ?: localCopy("Please try again.")
    }

    fun run(action: suspend () -> Unit) {
        val current = service
        viewModelScope.launch {
            try {
                action()
            } catch (e: Exception) {
                if (current == null || current === service) issue(e)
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
        attachment = null
        navigation.reset()
        previousSpace = 0
        spacesReady = false
        history.clear()
        votes.clear()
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
        retrying = false
        busy = false
    }

    fun logout() {
        val old = service
        forget()
        viewModelScope.launch { runCatching { old?.api("/logout", "POST") } }
    }

    internal fun callPath(room: Obj) = "$path/rooms/" + room.id + "/call"

    internal fun callEntry(room: Obj) = callEntry(callPath(room))

    internal fun callEntry(requested: String) =
        resolveCallEntry(
            callTarget?.path,
            requested,
            paused = paused && requested.startsWith("$path/"),
            switching = navigation.pending != null,
        )

    fun call(target: Obj, mode: String = "audio") {
        if (callTarget != null) {
            if (callEntry(target) == CallEntry.Restore) minimized = false
            return
        }
        if (paused) {
            problem = localCopy("Resume this conversation to call.")
            return
        }
        if (navigation.pending != null || rooms.none { it.id == target.id }) return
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
        val result = runCatching { current.query("/calls") }.getOrNull() ?: return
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
        watch = viewModelScope.launch {
            var backoff = 1800L
            while (isActive && current === service) {
                try {
                    // The server registers this listener before sending ready.
                    // Taking the snapshot afterwards closes the gap between
                    // resuming the app and subscribing to the next message.
                    val call = current.request("/watch")
                    live = call
                    withContext(Dispatchers.IO) {
                        call.execute().use { result ->
                            val source = current.body(result).source()
                            while (isActive) {
                                val line = source.readUtf8Line() ?: break
                                if (!line.startsWith("data: ")) continue
                                val evt = Obj(line.substring(6))
                                withContext(Dispatchers.Main) {
                                    if (current !== service) return@withContext
                                    if (evt.has("endedInvite"))
                                        alerts.cancelOffer(evt.text("endedInvite"))
                                    alerts.activity(evt)
                                    val kind = evt.text("kind")
                                    val here = evt.optLong("space") == space.id && evt.optLong("room") == rid
                                    if (kind == "ready") {
                                        reload()
                                        if (current !== service) return@withContext
                                        online = true
                                        retrying = false
                                        backoff = 1800L
                                    } else if (kind == "call" || kind == "ring") getCalls()
                                    else if (kind == "change" && evt.optBoolean("reaction") && evt.id > 0) {
                                        if (here && history.message(evt.id) != null) {
                                            val updates = history.reactions
                                            val address = channel
                                            this@Hub.run {
                                                try {
                                                    syncReaction(current, address, updates, evt.id)
                                                } catch (error: IOException) {
                                                    // The next snapshot can reconcile a missed change.
                                                    if (error is ServiceError && error.code == 401)
                                                        throw error
                                                }
                                            }
                                        }
                                    } else if (here && kind == "change" && evt.id > 0 && tab == Destination.Chat) {
                                        val address = channel
                                        history.reconcile(evt.id) { current.messageAt(address, evt.id) }
                                    } else if (here && kind == "message" && tab == Destination.Chat) {
                                        // A snapshot or a previous page may have covered a burst
                                        // of messages while the watch connection was catching up.
                                        if (!history.caughtUp || history.message(evt.id) == null)
                                            refresh(HistoryUpdate.Newer)
                                    } else reload()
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
                }
                if (!isActive || service !== current) break
                retrying = false
                online = false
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
        retrying = false
    }

    fun reconnect() {
        if (service == null || online || retrying) return
        stop()
        retrying = true
        begin()
    }

    override fun onCleared() {
        stop()
        navigation.reset()
    }

    fun pickSpace(group: Obj) {
        val chat = group.optLong("peer") > 0
        if (group.id == space.id) {
            close()
            if (chat && tab != Destination.Chat) openTab(Destination.Chat)
            return
        }
        switchTo(SpaceTarget(group.id, group.name, if (chat) Destination.Chat else null))
    }

    internal fun switchTo(target: SpaceTarget) {
        if (navigation.pending == target) return
        run { loadSpace(target) }
    }

    fun cancelSwitch() {
        navigation.cancel()
        if (!spacesReady && service != null && watch?.isActive == true) {
            stop()
            begin()
        }
    }

    suspend fun reload(target: Long = 0) {
        val name = if (target != 0L) spaces.firstOrNull { it.id == target }?.name else null
        loadSpace(if (target != 0L) SpaceTarget(target, name.orEmpty()) else null)
    }

    private suspend fun loadSpace(target: SpaceTarget?) {
        val current = service ?: return
        val request = navigation.begin(target, currentCoroutineContext()[Job]) ?: return
        if (target != null) history.draft.interruptWaiting()
        val account: Obj
        val memberships: List<Obj>
        val group: Obj?
        val update: Obj
        val selectedRoom: Long
        try {
            val profile = current.query("/me")
            if (!navigation.current(request) || current !== service) return
            account = profile.getJSONObject("user")
            memberships = profile.list("spaces")
            val accountKey = current.origin + "-" + account.id
            val wanted = target?.id ?: space.id.takeIf { it != 0L } ?: local.getLong(accountKey, 0)
            group =
                memberships.firstOrNull { it.id == wanted }
                    ?: if (target == null) memberships.firstOrNull()
                    else error(localCopy("This space is no longer available."))
            update = if (group != null) current.query("/spaces/" + group.id) else Obj()
            if (!navigation.current(request) || current !== service) return
            val available = update.list("rooms")
            if (group != null) {
                check(update.optJSONObject("space")?.id == group.id && available.isNotEmpty()) {
                    localCopy("The server returned an unexpected response.")
                }
            }
            val remembered =
                when {
                    group == null -> 0
                    target?.room != null -> target.room
                    group.id == space.id -> rid
                    else -> local.getLong("$accountKey/room/" + group.id, 0)
                }
            selectedRoom =
                available.firstOrNull { it.id == remembered }?.id
                    ?: if (target?.room != null) error(localCopy("Message no longer available."))
                    else available.firstOrNull()?.id ?: 0L
        } catch (e: Exception) {
            val picker = screen == "spaces" && target != null
            val retry =
                picker && e !is CancellationException && !(e is ServiceError && e.code == 401)
            if (navigation.finish(request, error = retry) && current === service && !retry) {
                if (
                    target != null &&
                        !spacesReady &&
                        e !is CancellationException &&
                        !(e is ServiceError && e.code == 401)
                )
                    cancelSwitch()
                throw e
            }
            return
        }

        // Publish the confirmed address and its draft in one main-thread turn.
        if (!navigation.finish(request)) return
        val previous = space.id
        if (target == null && (previous != group?.id || selectedRoom != rid))
            navigation.changeAddress()
        if (group?.id != previous || target != null) {
            if (previous != 0L && previous != group?.id && !direct) previousSpace = previous
            close()
            searching = false
        }
        me = account
        spaces = memberships
        snapshot = update
        spacesReady = true
        history.selectRoom(selectedRoom, group?.id ?: 0)
        if (paused) history.draft.interruptWaiting()
        history.observeLatest(room?.optLong("latest") ?: 0L)
        history.retain(memberships.mapTo(mutableSetOf()) { it.id })
        if (group == null) {
            callTarget = null
            calls = emptyList()
            missed = emptyList()
            alerts.offer(emptyList(), 0)
            tab = Destination.Spaces
            return
        }
        if (target?.destination != null) tab = target.destination
        lastGroupSync = android.os.SystemClock.elapsedRealtime()
        if (paused && callTarget?.path?.startsWith("$path/") == true) callTarget = null
        local.edit {
            putLong(key, group.id)
            putLong("$key/room/" + group.id, selectedRoom)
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
        navigation.cancel()
        attachment = null
        if (tab != next) {
            history.draft.interruptWaiting()
            navigation.changeAddress()
        }
        tab = next
        if (!online) return
        if (next == Destination.Chat && history.target == null) run { refresh() }
        val stale = android.os.SystemClock.elapsedRealtime() - lastGroupSync > 30000L
        if (next == Destination.Spaces && (stale || space.id == 0L)) run { reload() }
    }

    fun openRoom(id: Long, message: Long? = null) {
        if (rooms.none { it.id == id }) return
        if (id != rid || tab != Destination.Chat) navigation.changeAddress()
        close()
        local.edit { putLong("$key/room/" + space.id, id) }
        history.selectRoom(id, space.id)
        history.target = message?.let { MessageTarget(it, MessageSource.Search) }
        tab = Destination.Chat
        if (message == null && online) run { refresh() }
    }

    fun replyTo(post: Obj) {
        if (!canActOn(post) || history.draft.edit != null) return
        history.draft.reply = post.asReply()
        history.draft.focusReply = true
    }

    internal fun currentMessage(post: Obj): Obj? {
        if (tab != Destination.Chat || post.optLong("room") != rid) return null
        return history.message(post.id)
    }

    private fun canActOn(post: Obj) =
        foreground &&
            (chatActive || screen == "post" && selected.id == post.id && tab == Destination.Chat) &&
            navigation.pending == null &&
            !paused &&
            post.optLong("room") == rid

    internal fun canCompose(draft: MessageDraft, destination: String): Boolean =
        chatActive &&
            online &&
            !paused &&
            room != null &&
            history.draft === draft &&
            channel == destination

    internal fun beginEdit(post: Obj) {
        val message = currentMessage(post) ?: return
        if (!canActOn(message) || !rights(message).edit) return
        if (history.draft.beginEdit(message.id, message.text("text"), message.optLong("edited")))
            close()
    }

    internal fun saveEdit(draft: MessageDraft, destination: String, edit: MessageEdit) {
        val sender = service ?: return
        val version = navigation.addressVersion
        val address = "$path/messages/" + edit.id
        val retrying = edit.error == "Save failed"
        run {
            var edited = 0L
            val saved =
                edit.save(
                    eligible = {
                        draft.edit === edit &&
                            service === sender &&
                            navigation.permitsSend(version) &&
                            canCompose(draft, destination)
                    },
                    current = {
                        val local = history.messages.firstOrNull { it.id == edit.id }
                        val row =
                            if (retrying || local == null) sender.messageAt(destination, edit.id)
                            else local
                        row?.takeIf { rights(it).edit }?.let {
                            edited = it.optLong("edited")
                            it.text("text")
                        }
                    },
                ) { text ->
                    val result =
                        sender.api(
                            address,
                            "PATCH",
                            json("text" to text, "previousEdit" to edit.previousEdit),
                        )
                    edited = result.optLong("edited", System.currentTimeMillis())
                }
            if (!saved) return@run
            draft.finishEdit(edit)
            if (service !== sender || history.draft !== draft || channel != destination) return@run
            if (edited > 0) history.confirmedChange(edit.id, edit.text.trim(), edited)
            refresh()
        }
    }

    internal fun sendMessage(
        draft: MessageDraft,
        destination: String,
        followLatest: () -> Unit,
        retry: PendingMessage? = null,
    ) {
        if (!canCompose(draft, destination)) return
        val sender = service ?: return
        val author = me
        val roomId = rid
        val version = navigation.addressVersion
        val archive = history.inArchive
        val anchor = history.reading.anchor()
        fun currentAddress() =
            sender === service && author.id > 0L && author.id == me.id && tab == Destination.Chat && foreground &&
                online && !paused && room != null && history.draft === draft && channel == destination &&
                navigation.permitsSend(version)
        fun samePosition() =
            currentAddress() && chatActive && history.target == null && anchor.unchanged(history.reading)
        run {
            val delivered =
                draft.sendIfCurrent(
                    eligible = ::currentAddress,
                    original = { sender.original(destination, it) },
                    author = author.id,
                    after = history.messages.lastOrNull()?.id ?: 0L,
                    retry = retry,
                    onQueued = { pending ->
                        pending.departure = android.os.SystemClock.uptimeMillis()
                        if (!archive && samePosition()) followLatest()
                    },
                ) { message ->
                    val send = checkNotNull(draft.pending?.takeIf { it.message === message })
                    val result =
                        sender.api(
                            "$destination/messages",
                            "POST",
                            json(
                                "text" to message.text,
                                "client" to message.clientId,
                                "reply" to message.replyId,
                            ),
                        )
                    if (!result.confirms(message, author.id, roomId)) throw IOException()
                    if (!send.confirmed && currentAddress())
                        history.accepted(
                            result.id,
                            result.optLong("created", System.currentTimeMillis()),
                            author,
                            send,
                        )
                }
            if (!currentAddress() || draft.sending || history.caughtUp || (!delivered && history.inArchive))
                return@run
            val leaveArchive = delivered && archive && history.inArchive && samePosition()
            try {
                if (leaveArchive) history.load(sender, destination, HistoryUpdate.Latest, ::samePosition)
                else refresh(if (history.inArchive) HistoryUpdate.Newer else HistoryUpdate.Current)
                if (leaveArchive && !history.inArchive && samePosition()) followLatest()
            } catch (failure: IOException) {
                // Receipt is final. A later watch refresh can replace the cached
                // row without asking the user to send the same message again.
                if (failure is ServiceError && failure.code == 401) throw failure
            }
        }
    }

    private suspend fun syncReaction(
        sender: Service,
        destination: String,
        updates: ReactionUpdates,
        id: Long,
    ) {
        fun current() =
            sender === service && destination == channel && updates === history.reactions
        if (!current() || history.message(id) == null) return
        updates.refresh(
            id,
            fetch = {
                if (current()) sender.messageAt(destination, id)?.reactionSet() else null
            },
            latest = { if (current()) history.message(id)?.reactionSet() else null },
        ) { reactions ->
            if (current()) history.updateReactions(id, reactions)
        }
    }

    internal fun toggleReaction(post: Obj, emoji: String) {
        if (!canActOn(post) || !online) return
        val message = currentMessage(post) ?: return
        val sender = client
        val destination = channel
        val endpoint = "$path/messages/" + message.id + "/react"
        val reaction = Reaction(me.id, emoji)
        val updates = history.reactions
        if (screen == "post") close()
        val selected = reaction !in updates.displayed(message.id, message.reactionSet())
        val write = updates.begin(message.id, reaction, selected) ?: return
        fun current() =
            sender === service && destination == channel && updates === history.reactions
        run {
            try {
                write.deliver { next ->
                    if (!current() || paused || history.message(message.id) == null) return@deliver
                    val result = sender.api(endpoint, "POST", json("emoji" to emoji, "selected" to next))
                    if (!current()) return@deliver
                    val confirmed = result.opt("selected") as? Boolean
                    if (confirmed == null) {
                        syncReaction(sender, destination, updates, message.id)
                    } else {
                        val latest = history.message(message.id)?.reactionSet() ?: return@deliver
                        history.updateReactions(message.id, latest.withSelection(reaction, confirmed))
                    }
                }
            } catch (failure: Exception) {
                if (failure is CancellationException) throw failure
                if (!current()) return@run
                if (failure is IOException && failure !is ServiceError) {
                    val latest = history.message(message.id)?.reactionSet() ?: return@run
                    if ((reaction in latest) == write.selected) return@run
                }
                throw failure
            } finally {
                updates.finish(write)
            }
        }
    }

    fun vote(spaceId: Long, event: Obj, status: String) {
        val sender = service ?: return
        val details = screen == "event" && selected.id == event.id
        if (
            !foreground ||
                !online ||
                paused ||
                spaceId != space.id ||
                navigation.pending != null ||
                (!details && visibleTab != Destination.Events)
        )
            return
        val destination = "$path/events/" + event.id + "/rsvp"
        run {
            votes.choose(spaceId, event.id, status) { response ->
                sender.api(destination, "POST", json("status" to response))
            }
            if (sender === service && space.id == spaceId && votes.pending(spaceId, event.id) == null)
                reload()
        }
    }

    fun unread(room: Obj): Int {
        val acknowledged = history.readThrough(ChannelAddress(space.id, room.id))
        return if (acknowledged > 0 && acknowledged >= room.optLong("latest")) 0
        else room.optInt("unread")
    }

    suspend fun readThrough(message: Long) {
        if (
            !history.caughtUp ||
                history.target != null ||
                !chatActive ||
                history.messages.lastOrNull()?.id != message
        )
            return
        val sender = client
        val address = ChannelAddress(space.id, rid)
        if (history.readThrough(address) >= message) return
        sender.api("$channel/read", "POST", json("last" to message))
        if (service === sender && spaces.any { it.id == address.space })
            history.acknowledge(address, message)
    }

    fun panel(name: String, item: Obj = Obj()) {
        navigation.cancel()
        attachment = null
        selected = item
        screen = name
    }

    fun close() {
        navigation.cancel()
        attachment = null
        screen = ""
        selected = Obj()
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
                if (service === current) busy = false
            }
        }
    }
}
