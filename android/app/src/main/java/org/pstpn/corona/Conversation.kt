package org.pstpn.corona

import android.Manifest
import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Rational
import android.view.View
import android.view.ViewGroup.LayoutParams
import android.webkit.*
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewModelScope
import java.io.FileInputStream
import java.net.URI
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt
import kotlinx.coroutines.*
import org.json.JSONObject

data class CallTarget(
    val path: String,
    val name: String,
    val service: Service,
    val mode: String = "audio",
    val invite: String = "",
)

@Composable
private fun AudioActionIcon(listen: Boolean) {
    Canvas(Modifier.size(18.dp)) {
        val w = size.width
        val stroke = 1.65.dp.toPx()
        if (listen) {
            drawArc(
                Pearl,
                180f,
                180f,
                false,
                Offset(w * .1f, w * .12f),
                Size(w * .8f, w * .8f),
                style = Stroke(stroke),
            )
            for (x in listOf(.1f, .9f)) {
                drawLine(
                    Pearl,
                    Offset(w * x, w * .50f),
                    Offset(w * x, w * .8f),
                    stroke,
                    StrokeCap.Round,
                )
                drawLine(
                    Pearl,
                    Offset(w * (.5f + (x - .5f) * .7f), w * .57f),
                    Offset(w * (.5f + (x - .5f) * .7f), w * .84f),
                    stroke,
                    StrokeCap.Round,
                )
            }
        } else {
            listOf(.1f, .26f, .41f, .19f, .32f).forEachIndexed { index, half ->
                val x = w * (.1f + .2f * index)
                drawLine(
                    Pearl,
                    Offset(x, w * (.5f - half)),
                    Offset(x, w * (.5f + half)),
                    stroke,
                    StrokeCap.Round,
                )
            }
        }
    }
    Spacer(Modifier.width(6.dp))
}

@Composable
private fun CallChannel(hub: Hub, current: Obj?, place: WorkspacePlace) {
    if (hub.direct) return
    val label = "# " + (current?.name ?: localCopy("Channel"))
    if (hub.rooms.size <= 1) {
        Text(label, color = Iris, style = MaterialTheme.typography.titleMedium)
        return
    }
    var menu by remember(hub.space.id) { mutableStateOf(false) }
    Box {
        TextButton(
            onClick = { menu = true },
            modifier = Modifier.heightIn(min = CoronaStyle.minimumTarget),
            shape = RoundedCornerShape(CoronaStyle.radius),
            colors = ButtonDefaults.textButtonColors(containerColor = Iris.copy(.1f)),
        ) {
            Text(label, Modifier.weight(1f, fill = false), color = Pearl, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(6.dp))
            Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.size(19.dp), tint = Iris)
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            hub.rooms.forEach { room ->
                DropdownMenuItem(
                    text = { Text("# " + room.name) },
                    trailingIcon = {
                        if (room.id == current?.id) Icon(Icons.Outlined.Check, localCopy("Current"))
                    },
                    onClick = {
                        place.callRoom = room.id
                        menu = false
                    },
                )
            }
        }
    }
}

@Composable
private fun CallActions(hub: Hub, current: Obj?, entry: CallEntry, live: Obj?, stacked: Boolean = false) {
    // When connected, the return strip already owns this action.
    if (entry == CallEntry.Restore) return
    val enabled = entry != CallEntry.Unavailable
    Button(
        onClick = { current?.let { hub.call(it) } },
        modifier = Modifier.fillMaxWidth().heightIn(min = 54.dp),
        shape = RoundedCornerShape(17.dp),
        colors = ButtonDefaults.buttonColors(containerColor = Iris, contentColor = Coal),
        enabled = enabled,
    ) {
        Icon(Icons.Outlined.Phone, null, Modifier.size(19.dp))
        Spacer(Modifier.width(8.dp))
        Text(
            localCopy(
                if (live != null) "Join call"
                else if (hub.direct) "Call" else "Start call"
            ),
            style = MaterialTheme.typography.titleMedium,
        )
    }
    if (hub.callTarget == null) {
        if (stacked) {
            CallSecondary(hub, current, live, enabled, Modifier.fillMaxWidth(), Modifier.fillMaxWidth())
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CallSecondary(hub, current, live, enabled, Modifier.weight(1f), Modifier.weight(1.2f))
            }
        }
    }
}

@Composable
private fun CallSecondary(
    hub: Hub,
    current: Obj?,
    live: Obj?,
    enabled: Boolean,
    modifier: Modifier,
    testModifier: Modifier,
) {
    TextButton(
        onClick = { current?.let { hub.call(it, "listen") } },
        modifier = modifier.heightIn(min = CoronaStyle.minimumTarget),
        enabled = enabled,
        contentPadding = PaddingValues(4.dp),
    ) {
        AudioActionIcon(listen = true)
        Text(
            localCopy(
                if (hub.direct && live == null) "Call with mic off"
                else "Listen only"
            ),
            color = Pearl,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
        )
    }
    TextButton(
        onClick = { current?.let { hub.call(it, "check") } },
        modifier = testModifier.heightIn(min = CoronaStyle.minimumTarget),
        enabled = enabled,
        contentPadding = PaddingValues(4.dp),
    ) {
        AudioActionIcon(listen = false)
        Text(
            localCopy("Test audio and video"),
            color = Pearl,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
        )
    }
}

internal fun callInvitationHint(serverRings: Boolean?, direct: Boolean, contactVisible: Boolean) =
    when {
        serverRings == null -> null
        !serverRings -> "Others must join from Calls. Update the server to ring them."
        !direct -> "Join quietly or invite someone to ring them."
        contactVisible -> null
        else -> "Only your contact will ring."
    }

@Composable
private fun CallHint(peers: String, hint: String?) {
    if (peers.isNotBlank()) {
        Text(
            peers,
            color = Quiet,
            maxLines = 2,
            modifier = Modifier.padding(top = CoronaStyle.compact),
        )
    }
    if (hint != null)
        Text(
            localCopy(hint),
            color = Quiet,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.padding(top = CoronaStyle.compact),
        )
}

@Composable
internal fun Calls(hub: Hub, place: WorkspacePlace) {
    val compact = compactList()
    val screen = LocalWindowInfo.current.containerSize
    val short = with(LocalDensity.current) { screen.height.toDp() < 500.dp }
    val wide = short && with(LocalDensity.current) {
        screen.width.toDp() >= 540.dp && screen.width.toDp() / fontScale >= 400.dp
    }
    val stacked = wide && with(LocalDensity.current) { screen.width.toDp() / fontScale < 630.dp }
    val current = place.selectedCallRoom(hub)
    val upcoming = hub.events.filter { it.end > System.currentTimeMillis() }.take(2)
    val available = hub.calls.filterNot {
        it.callPath == hub.callTarget?.path ||
            (it.optLong("room") == current?.id && it.optLong("space") == hub.space.id)
    }
    LaunchedEffect(hub.space.id) { hub.getCalls() }
    LazyColumn(
        Modifier.fillMaxSize(),
        state = place.calls,
        contentPadding = outer,
        verticalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
    ) {
        item(key = "room", contentType = "room") {
            val entry = current?.let { hub.callEntry(it) } ?: CallEntry.Unavailable
            val live = hub.calls.firstOrNull {
                it.optLong("room") == current?.id && it.optLong("space") == hub.space.id
            }
            val peers = live?.list("peers")?.joinToString(", ") { it.name }.orEmpty()
            val hint =
                when {
                    hub.callTarget != null &&
                        (entry == CallEntry.Unavailable || available.isNotEmpty()) ->
                        "End this call before joining another."
                    hub.callTarget != null || live != null -> null
                    else ->
                        callInvitationHint(
                            hub.serverRings,
                            hub.direct,
                            contactVisible = hub.space.name.isNotBlank() && hub.navigation.pending == null,
                        )
                }
            val hasContext = !hub.direct || peers.isNotBlank() || hint != null
            if (wide && hasContext && entry != CallEntry.Restore) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(CoronaStyle.inset)) {
                    Column(Modifier.weight(1f)) {
                        CallChannel(hub, current, place)
                        CallHint(peers, hint)
                        if (stacked && hub.callTarget == null) NearbyCinemaButton()
                    }
                    Column(Modifier.weight(1.3f)) {
                        CallActions(hub, current, entry, live, stacked)
                        if (!stacked && hub.callTarget == null) NearbyCinemaButton()
                    }
                }
            } else {
                if (!short) {
                    CallRibbon(
                        active = hub.tab == Destination.Calls && hub.screen.isEmpty() &&
                            !hub.searching && hub.callTarget == null
                    )
                    Spacer(Modifier.height(CoronaStyle.gap))
                }
                if (hasContext) {
                    CallChannel(hub, current, place)
                    CallHint(peers, hint)
                    if (entry != CallEntry.Restore) Spacer(Modifier.height(CoronaStyle.inset))
                }
                CallActions(hub, current, entry, live, stacked = compact)
                if (hub.callTarget == null) NearbyCinemaButton()
            }
        }
        if (available.isNotEmpty())
            item(key = "notice", contentType = "heading") {
                Text(localCopy("Live now"), style = MaterialTheme.typography.titleLarge)
            }
        items(available, key = { it.callPath }, contentType = { "call" }) { call ->
            val route = call.callPath
            val entry = hub.callEntry(route)
            Row(
                Modifier.fillMaxWidth()
                    .clickable(enabled = entry != CallEntry.Unavailable) {
                        hub.callTarget =
                            CallTarget(route, call.text("label"), hub.client, invite = call.offerId)
                    }
                    .heightIn(min = 48.dp)
                    .padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        call.text("label"),
                        fontWeight = FontWeight.Bold,
                        color = if (entry == CallEntry.Unavailable) Quiet else Snow,
                    )
                    Text(call.list("peers").joinToString(", ") { it.name }, color = Quiet)
                }
                if (entry != CallEntry.Unavailable)
                    Text(
                        localCopy("Join"),
                        color = Iris,
                    )
            }
        }
        if (hub.missed.isNotEmpty())
            item(key = "missed", contentType = "heading") {
                Text(localCopy("Missed calls"), style = MaterialTheme.typography.titleLarge)
            }
        items(hub.missed, key = { "missed-" + it.text("id") }, contentType = { "missed" }) {
            MissedCallRow(hub, it)
        }
        if (upcoming.isNotEmpty())
            item(key = "upcoming", contentType = "heading") {
                Text(localCopy("Coming up"), style = MaterialTheme.typography.titleLarge)
            }
        items(
            upcoming,
            key = { it.id },
            contentType = { "event" },
        ) {
            EventRow(hub, it, compact)
        }
    }
}

// The app ID identifies the enclosing app to embedded players via Referer.
// The document itself is always loaded from assets, never from this host.
internal const val ROOM_ORIGIN = "https://" + BuildConfig.APPLICATION_ID
internal const val ROOM_URL = "$ROOM_ORIGIN/"

internal fun playerFrame(url: String): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    if (uri.scheme != "https" || uri.rawAuthority != uri.host) return false
    val path = uri.rawPath ?: return false
    return when (uri.host) {
        "www.youtube-nocookie.com" -> path.matches(Regex("/embed/[a-zA-Z0-9_-]{11}"))
        "player.vimeo.com" -> path.matches(Regex("/video/[1-9][0-9]{0,18}"))
        "rutube.ru" -> path.matches(Regex("/play/embed/[a-fA-F0-9]{32}/?"))
        "vkvideo.ru" -> {
            val query = uri.rawQuery.orEmpty().split('&')
            path == "/video_ext.php" &&
                query.any { it.matches(Regex("oid=-?[1-9][0-9]{0,18}")) } &&
                query.any { it.matches(Regex("id=[1-9][0-9]{0,18}")) }
        }
        else -> false
    }
}

internal fun Obj.integer(name: String): Long? {
    val value = opt(name) as? Number ?: return null
    return if (value is Int || value is Long) value.toLong() else null
}

// Only server responses for the current peer can authorize a file. An older
// poll must never restore a stopped watch, even if it named the same file.
internal class WatchedFile {
    private var version = -1L
    var session: String? = null
        private set
    var local = false
        private set
    var file: Long? = null
        private set
    var shared: SharedVideo? = null
        private set

    fun update(
        next: Long,
        id: String?,
        kind: String?,
        source: String?,
        size: Long? = null,
        mime: String? = null,
        own: Boolean? = null,
    ): Boolean {
        if (next <= version) return false
        version = next
        val selected =
            if (kind == "drive" && !id.isNullOrEmpty())
                source?.toLongOrNull()?.takeIf { it > 0 && it.toString() == source }
            else null
        val localVideo = !id.isNullOrEmpty() && kind == "local"
        val stream =
            if (kind == "stream" && source == "" && id != null &&
                size != null && mime != null && own != null)
                runCatching { SharedVideo(id, size, mime, own) }.getOrNull()
            else null
        val changed = session != id || selected != file || local != localVideo || stream != shared
        session = id
        local = localVideo
        file = selected
        shared = stream
        return changed
    }
}

private class LocalMovie(
    private val file: FileInputStream,
    val mime: String,
    val share: Boolean,
) {
    val total = file.channel.size()
    val url = movieURL("__movie")

    init {
        require(total in 1..MAX_MOVIE_SIZE && file.channel.read(ByteBuffer.allocate(1), 0L) == 1)
    }

    fun close() {
        runCatching { file.close() }
    }

    fun publisher(route: CallTarget, video: SharedVideo): MoviePublisher? =
        if (video.permits(share, total, mime)) MoviePublisher(route, video, file.channel)
        else null

    fun response(request: WebResourceRequest): WebResourceResponse? {
        if (!canReadMovie(request, url) || !file.channel.isOpen) return null
        return movieResponse(VideoInfo(total, mime), requestedRange(request)) { MovieInput(file.channel, it) }
    }

    companion object {
        fun open(context: Context, uri: Uri, share: Boolean): LocalMovie {
            val authority = requireNotNull(uri.authority).substringAfterLast('@')
            require(
                uri.scheme == "content" && authority.isNotEmpty() &&
                    !authority.startsWith(context.packageName)
            )
            val access =
                context.checkUriPermission(
                    uri,
                    android.os.Process.myPid(),
                    android.os.Process.myUid(),
                    Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
            require(access == PackageManager.PERMISSION_GRANTED)
            val resolver = context.contentResolver
            val mime = requireNotNull(resolver.getType(uri))
            require(movieMime(mime, share))
            val fd = requireNotNull(resolver.openFileDescriptor(uri, "r"))
            return try {
                LocalMovie(ParcelFileDescriptor.AutoCloseInputStream(fd), mime, share)
            } catch (e: Exception) {
                fd.close()
                throw e
            }
        }
    }
}

private class Signals(val hub: Hub, val route: CallTarget) {
    val videoRoute = PlayerRoute()
    @Volatile var view: WebView? = null
    val display = ScreenShare { view }
    var activity: MainActivity? = null
    private var leave: Obj? = null
    private val ended = AtomicBoolean(false)
    private var renewal: Job? = null
    private var lastPoll = 0L
    private val audio = CallAudio(hub.getApplication()) { finish() }
    private var port: WebMessagePort? = null
    private var acknowledged = false
    private var handshake: Job? = null
    private var watch = WatchedFile()
    @Volatile private var localMovie: LocalMovie? = null
    @Volatile private var remoteMovie: RemoteMovie? = null
    private var sharingStart: LocalMovie? = null
    private var publisher: MoviePublisher? = null
    private var pendingMovie: Job? = null
    private class Selection(val id: Long, val share: Boolean)
    private var picker: Selection? = null
    private var choosing = false
    var pickVideo: (() -> Unit)? = null

    private fun current(v: WebView): Boolean =
        !ended.get() && view === v && hub.callTarget === route && hub.service === route.service &&
            v.url == ROOM_URL

    fun ready(): Boolean = acknowledged && view?.let(::current) == true

    fun bind(v: WebView) {
        view = v
        handshake =
            hub.viewModelScope.launch {
                delay(8_000)
                if (!acknowledged && view === v && hub.callTarget === route) {
                    hub.problem = localCopy("Unable to open the call.")
                    finish()
                }
            }
    }

    fun attach(v: WebView) {
        if (port != null || !current(v)) return
        val (native, page) = v.createWebMessageChannel()
        port = native
        native.setWebMessageCallback(
            object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(sender: WebMessagePort, message: WebMessage) {
                    if (port !== native || !current(v)) return
                    val raw = message.data ?: return
                    if (acknowledged) {
                        request(raw)
                        return
                    }
                    if (raw != "corona:ready") return
                    acknowledged = true
                    handshake?.cancel()
                    handshake = null
                    val origin = route.service.origin.takeIf { it.startsWith("https://") }.orEmpty()
                    v.evaluateJavascript(
                        "ready(" +
                            JSONObject.quote(route.name) + "," +
                            JSONObject.quote(route.mode) + "," +
                            JSONObject.quote(route.invite) + ",true," +
                            JSONObject.quote(origin) + ")",
                        null,
                    )
                    if (hub.minimized) v.evaluateJavascript("window.collapseCall?.()", null)
                }
            }
        )
        v.postWebMessage(WebMessage("corona:bridge", arrayOf(page)), ROOM_ORIGIN.toUri())
    }

    private fun chooseVideo(id: Long, share: Boolean) {
        val launch = pickVideo
        if (
            launch == null || leave == null || hub.minimized || view?.hasWindowFocus() != true ||
                choosing || (watch.session != null && (share || !watch.local))
        ) {
            completePick(id, null)
            return
        }
        releaseMovie()
        picker = Selection(id, share)
        choosing = true
        try {
            launch()
        } catch (_: RuntimeException) {
            picker = null
            choosing = false
            completePick(id, null, failed = true)
        }
    }

    private fun completePick(id: Long, movie: LocalMovie?, failed: Boolean = false) {
        if (!ready()) return
        val response =
            when {
                failed -> json("error" to localCopy("Cannot read the file."))
                movie == null -> json("data" to JSONObject.NULL)
                movie.share ->
                    json("data" to json("url" to movie.url, "size" to movie.total, "mime" to movie.mime))
                else -> json("data" to json("url" to movie.url))
            }
        view?.evaluateJavascript("complete($id,$response)", null)
    }

    fun videoResult(uri: Uri?) {
        choosing = false
        val choice = picker ?: return
        val id = choice.id
        val app = hub.getApplication<android.app.Application>()
        hub.viewModelScope.launch {
            var selected: LocalMovie? = null
            try {
                if (uri != null)
                    withContext(Dispatchers.IO) {
                        selected = runCatching { LocalMovie.open(app, uri, choice.share) }.getOrNull()
                    }
                if (picker !== choice) return@launch
                picker = null
                if (!ready() || hub.minimized || leave == null || selected == null) {
                    completePick(id, null, failed = uri != null && selected == null)
                    return@launch
                }
                val movie = checkNotNull(selected)
                localMovie = movie
                selected = null
                completePick(id, movie)
                if (!movie.share && watch.session == null)
                    pendingMovie =
                        hub.viewModelScope.launch {
                            delay(60_000)
                            if (localMovie === movie && watch.session == null) releaseMovie()
                        }
            } finally {
                selected?.close()
            }
        }
    }

    private fun releaseRemote() {
        val previous = remoteMovie
        remoteMovie = null
        previous?.close()
    }

    private fun releaseMovie() {
        releaseRemote()
        publisher?.close()
        publisher = null
        sharingStart = null
        pendingMovie?.cancel()
        pendingMovie = null
        val previous = localMovie
        localMovie = null
        previous?.close()
        picker?.let { completePick(it.id, null) }
        picker = null
    }

    fun video(v: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (view !== v || ended.get()) return null
        return localMovie?.response(request) ?: remoteMovie?.response(request)
    }

    private fun stream(id: String): Obj {
        require(leave != null && id == watch.session && id.matches(Regex("[a-zA-Z0-9_-]{16}")))
        val source =
            watch.shared?.let { PlaybackSource.stream(route.path, it) }
                ?: PlaybackSource.drive(route.path, requireNotNull(watch.file))
        releaseRemote()
        val remote = RemoteMovie(route.service, source)
        remoteMovie = remote
        return json("url" to remote.url)
    }

    private fun observeWatch(result: Obj) {
        if (!result.has("watch")) return
        val version = result.integer("version") ?: return
        val value = result.optJSONObject("watch")
        val previous = watch.session
        val changed =
            watch.update(
                version,
                value?.opt("id") as? String,
                value?.opt("kind") as? String,
                value?.opt("source") as? String,
                value?.integer("size"),
                value?.opt("mime") as? String,
                value?.opt("own") as? Boolean,
            )
        if (!changed) return
        releaseRemote()
        val selected = localMovie
        // A poll can confirm the host's start before the HTTP start response.
        // A private copy or a preview alone must never become an upload source.
        if (previous == null && selected != null && value?.opt("own") == true) {
            if (watch.local && !selected.share) {
                pendingMovie?.cancel()
                pendingMovie = null
                return
            }
            if (
                selected === sharingStart &&
                    watch.shared?.permits(selected.share, selected.total, selected.mime) == true
            ) return
        }
        releaseMovie()
    }

    private suspend fun watchRequest(params: Obj): Obj {
        val operation = requireNotNull(params.optJSONObject("data"))
        val member = requireNotNull(leave)
        require(params.opt("peer") == member.opt("peer") && params.opt("key") == member.opt("key"))
        when (operation.opt("op") as? String) {
            "next" -> {
                val owner = requireNotNull(publisher)
                return owner.next(requireNotNull(operation.opt("id") as? String), params)
            }
            "start" -> if (operation.opt("kind") == "stream")
                return startSharing(params, operation, member)
            "stop" -> if (operation.opt("id") == watch.session) {
                publisher?.close()
                releaseRemote()
            }
        }
        return route.service.api(route.path, "POST", params)
    }

    private suspend fun startSharing(params: Obj, operation: Obj, member: Obj): Obj {
        val chosen = requireNotNull(localMovie)
        require(
            watch.session == null && sharingStart == null && chosen.share &&
                operation.opt("source") == "" && operation.integer("size") == chosen.total &&
                operation.opt("mime") == chosen.mime
        )
        sharingStart = chosen
        try {
            val reply = route.service.api(route.path, "POST", params)
            if (!ready() || member !== leave || sharingStart !== chosen) return reply
            // A poll may preserve a pending descriptor, but only the direct
            // acknowledgement of this start can allow it to supply bytes.
            observeWatch(reply)
            val accepted = reply.optJSONObject("watch")
            val active = watch.shared
            if (
                active != null && accepted != null && sharingStart === chosen &&
                    accepted.opt("id") == active.id && accepted.opt("kind") == "stream" &&
                    accepted.opt("source") == "" && accepted.opt("own") == true &&
                    accepted.integer("size") == chosen.total && accepted.opt("mime") == chosen.mime
            )
                publisher = chosen.publisher(route, active)
            return reply
        } finally {
            if (sharingStart === chosen) sharingStart = null
        }
    }

    // The WebView reports fractions of its own viewport. Android expects
    // the video's bounds in window pixels, including any system insets.
    private fun pictureParams(params: Obj): PictureInPictureParams {
        val options = PictureInPictureParams.Builder()
        val width = params.optInt("width")
        val height = params.optInt("height")
        if (width > 0 && height > 0) {
            val aspect =
                when {
                    width * 100L > height * 239L -> Rational(239, 100)
                    height * 100L > width * 239L -> Rational(100, 239)
                    else -> Rational(width, height)
                }
            options.setAspectRatio(aspect)
        }
        val screen = Rect()
        val source = params.optJSONArray("source")
        if (view?.getGlobalVisibleRect(screen) == true && source?.length() == 4) {
            fun coordinate(index: Int, length: Int): Int =
                (source.optDouble(index, 0.0).coerceIn(0.0, 1.0) * length).roundToInt()
            val image =
                Rect(
                    screen.left + coordinate(0, screen.width()),
                    screen.top + coordinate(1, screen.height()),
                    screen.left + coordinate(2, screen.width()),
                    screen.top + coordinate(3, screen.height()),
                )
            if (!image.isEmpty) options.setSourceRectHint(image)
        }
        return options.build()
    }

    fun resume() {
        if (ended.get() || leave == null) return
        audio.resume()
        view?.evaluateJavascript("window.resumeCall?.()", null)
    }

    fun back() {
        val target = view ?: return finish()
        target.evaluateJavascript("window.callBack?.()") { handled ->
            if (handled != "true" && view === target && hub.callTarget === route) {
                if (leave == null) finish() else hub.minimized = true
            }
        }
    }

    fun rendererStopped(lost: WebView) {
        if (view !== lost) return
        finish()
        (lost.parent as? android.view.ViewGroup)?.removeView(lost)
        lost.destroy()
    }

    fun navigationStarted(v: WebView) {
        if (view !== v || port == null) return
        v.stopLoading()
        finish()
    }

    private fun finish() {
        close()
        if (hub.callTarget === route) hub.callTarget = null
    }

    // Keep an existing peer alive if the WebView pauses its JavaScript
    // timers. Never acknowledge queued signaling on behalf of the WebView.
    private fun renewIfIdle(heartbeat: Boolean) {
        renewal?.cancel()
        lastPoll = SystemClock.elapsedRealtime()
        renewal =
            hub.viewModelScope.launch {
                while (isActive) {
                    delay(10_000)
                    val peer = leave ?: break
                    if (SystemClock.elapsedRealtime() - lastPoll < 17_000) continue
                    val message = Obj(peer.toString())
                    if (heartbeat) message.put("action", "keepalive")
                    else message.put("action", "poll").put("version", -1).put("after", 0)
                    try {
                        route.service.api(route.path, "POST", message)
                    } catch (e: ServiceError) {
                        if (e.code in setOf(401, 403, 404, 410) && isActive) {
                            finish()
                            break
                        }
                    } catch (_: java.io.IOException) {
                        // Retry at the next interval while connectivity recovers.
                    }
                }
            }
    }

    private fun clearWatch() {
        watch = WatchedFile()
        releaseMovie()
    }

    private fun releaseMedia() {
        clearWatch()
        display.stop()
        renewal?.cancel()
        renewal = null
        audio.close()
    }

    fun close() {
        if (ended.getAndSet(true)) return
        videoRoute.close()
        acknowledged = false
        handshake?.cancel()
        handshake = null
        runCatching { port?.close() }
        port = null
        releaseMedia()
        leave?.let { payload ->
            hub.viewModelScope.launch {
                runCatching { route.service.api(route.path, "POST", payload) }
            }
        }
        view = null
    }

    private fun request(raw: String) {
        if (raw.length > 68000 || !ready()) return
        val packet = runCatching { Obj(raw) }.getOrNull() ?: return
        val params = packet.optJSONObject("body") ?: return
        val action = params.opt("action") as? String ?: return
        if (action == "displayResult") {
            val token = params.opt("token") as? Int ?: return
            display.complete(token, params.opt("ok") as? Boolean ?: return)
            return
        }
        val id = packet.integer("id")?.takeIf { it in 1..Int.MAX_VALUE.toLong() } ?: return
        if (
            action !in
                setOf(
                    "join",
                    "signal",
                    "media",
                    "poll",
                    "leave",
                    "close",
                    "ring",
                    "contacts",
                    "link",
                    "admit",
                    "revoke",
                    "transfer",
                    "choice",
                    "watch",
                    "watchPick",
                    "watchRelease",
                    "watchFeed",
                    "watchStream",
                    "copyLink",
                    "screenStart",
                    "screenStop",
                    "picture",
                    "hand",
                    "route",
                    "audioDevices",
                    "minimize",
                )
        )
            return
        hub.viewModelScope.launch {
            if (!ready()) return@launch
            if (action == "close") {
                finish()
                return@launch
            }
            if (action == "watchPick") {
                chooseVideo(id, params.opt("share") == true)
                return@launch
            }
            if (action == "watchRelease") {
                val url = params.opt("url")
                if (url == null || url == localMovie?.url) releaseMovie()
                else if (url == remoteMovie?.url) releaseRemote()
                view?.evaluateJavascript("complete($id,{data:true})", null)
                return@launch
            }
            if (action == "screenStart" || action == "screenStop") {
                val token = params.optInt("token")
                val accepted =
                    if (action == "screenStart")
                        leave != null && !hub.minimized && display.start(token)
                    else {
                        display.stop(token)
                        true
                    }
                view?.evaluateJavascript("complete($id,{data:$accepted})", null)
                return@launch
            }
            if (action == "minimize") {
                if (leave != null && hub.callTarget === route) hub.minimized = true
                view?.evaluateJavascript("complete($id,{data:true})", null)
                return@launch
            }
            if (action == "poll") lastPoll = SystemClock.elapsedRealtime()
            if (action == "leave") clearWatch()
            val peer = leave
            val session = watch
            val answer =
                try {
                    val result =
                        if (action == "watch") watchRequest(params)
                        else if (action == "watchStream")
                            stream(requireNotNull(params.opt("id") as? String))
                        else if (action == "watchFeed") {
                            val owner = requireNotNull(publisher)
                            owner.feed(
                                requireNotNull(params.opt("id") as? String),
                                requireNotNull(params.integer("offset")),
                                requireNotNull(params.integer("limit")),
                            )
                        } else if (action == "picture") {
                            check(
                                leave != null &&
                                    !hub.minimized &&
                                    activity?.enterPictureInPictureMode(pictureParams(params)) == true
                            )
                            json("ok" to true)
                        } else if (action == "copyLink") {
                            val link = params.text("link")
                            check(
                                leave != null &&
                                    link.startsWith(route.service.origin + "/guest.html#")
                            )
                            hub.getApplication<android.app.Application>()
                                .getSystemService(android.content.ClipboardManager::class.java)
                                .setPrimaryClip(
                                    android.content.ClipData.newPlainText("Corona", link)
                                )
                            json("ok" to true)
                        } else if (action == "audioDevices") {
                            audio.devices(params.opt("selected") as? String)
                        } else route.service.api(route.path, "POST", params)
                    if (action == "join") {
                        val relay = result.remove("videoRelay") as? Obj
                        if (!ended.get() && relay != null && videoRoute.configure(route.service.origin, relay))
                            result.put("videoRelay", true)
                        if (leave?.text("peer") != result.text("peer")) clearWatch()
                        leave =
                            json(
                                "action" to "leave",
                                "peer" to result.text("peer"),
                                "key" to result.text("key"),
                            )
                        if (ended.get()) {
                            runCatching { route.service.api(route.path, "POST", leave!!) }
                            return@launch
                        }
                        renewIfIdle(result.optBoolean("keepalive"))
                    }
                    if (
                        ready() && leave != null &&
                            (action == "join" ||
                                (action == "poll" || action == "watch") &&
                                    leave === peer && watch === session)
                    )
                        observeWatch(result)
                    if (!ended.get() && leave != null && (action == "join" || action == "media")) {
                        audio.update(params.optBoolean("mic"))
                    }
                    if (action == "leave" && leave === peer) {
                        leave = null
                        releaseMedia()
                    }
                    json("data" to result)
                } catch (e: Exception) {
                    if (
                        e is ServiceError && e.code in setOf(401, 403, 404, 410) &&
                            action == "poll" && leave === peer
                    )
                        clearWatch()
                    val reason =
                        if (action == "watchFeed" || action == "watchStream" ||
                            action == "watch" && e !is ServiceError)
                            localCopy("Cannot read the file.")
                        else e.message ?: localCopy("Connection lost")
                    json(
                        "error" to reason,
                        "code" to ((e as? ServiceError)?.code ?: 0),
                    )
                }
            if (ready())
                view?.evaluateJavascript(
                    "complete($id,JSON.parse(" + JSONObject.quote(answer.toString()) + "))",
                    null,
                )
        }
    }
}

private fun authorize(
    ctx: Context,
    bridge: Signals,
    p: PermissionRequest,
    ask: ((Array<String>) -> Unit)?,
) {
    if (
        !bridge.ready() ||
            p.origin.toString() !in setOf(ROOM_ORIGIN, ROOM_URL) ||
            p.resources.isEmpty()
    ) {
        p.deny()
        return
    }
    val required = mutableListOf<String>()
    for (resource in p.resources) {
        when (resource) {
            PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                required.add(Manifest.permission.RECORD_AUDIO)
            PermissionRequest.RESOURCE_VIDEO_CAPTURE -> required.add(Manifest.permission.CAMERA)
            else -> {
                p.deny()
                return
            }
        }
    }
    val missing =
        required.filter { ctx.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
    if (missing.isEmpty()) p.grant(p.resources)
    else if (ask != null) ask(missing.toTypedArray()) else p.deny()
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CallSurface(hub: Hub, d: CallTarget) {
    val ctx = LocalContext.current
    val bridge = remember(d) { Signals(hub, d) }
    var permission by remember(bridge) { mutableStateOf<PermissionRequest?>(null) }
    val prompt =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            permission?.let { authorize(ctx, bridge, it, null) }
            permission = null
        }
    key(bridge) {
        val picker =
            rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
                result ->
                bridge.display.result(result.resultCode, result.data)
            }
        val videos =
            rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {
                bridge.videoResult(it)
            }
        DisposableEffect(bridge) {
            bridge.display.showPicker = { picker.launch(it) }
            bridge.pickVideo = {
                videos.launch(
                    PickVisualMediaRequest.Builder()
                        .setMediaType(ActivityResultContracts.PickVisualMedia.VideoOnly)
                        .build()
                )
            }
            onDispose {
                bridge.display.showPicker = null
                bridge.pickVideo = null
            }
        }
    }
    BackHandler(enabled = !hub.minimized) { bridge.back() }
    val focus = LocalFocusManager.current
    LaunchedEffect(bridge, hub.minimized) {
        if (!hub.minimized) focus.clearFocus(force = true)
        bridge.view?.importantForAccessibility =
            if (hub.minimized) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            else View.IMPORTANT_FOR_ACCESSIBILITY_YES
        bridge.view?.evaluateJavascript("window.collapseCall?.(${hub.minimized})", null)
        if (!hub.minimized) bridge.resume()
    }
    LifecycleResumeEffect(bridge) {
        bridge.resume()
        onPauseOrDispose {}
    }
    DisposableEffect(bridge) {
        val activity =
            generateSequence(ctx) { (it as? android.content.ContextWrapper)?.baseContext }
                .filterIsInstance<MainActivity>()
                .firstOrNull()
        bridge.activity = activity
        val listener =
            androidx.core.util.Consumer<androidx.core.app.PictureInPictureModeChangedInfo> { info ->
                bridge.view?.evaluateJavascript(
                    "window.pictureMode?.(" + info.isInPictureInPictureMode + ")",
                    null,
                )
            }
        activity?.addOnPictureInPictureModeChangedListener(listener)
        onDispose {
            activity?.removeOnPictureInPictureModeChangedListener(listener)
            bridge.activity = null
            permission?.deny()
            permission = null
            val old = bridge.view
            bridge.close()
            old?.stopLoading()
            old?.destroy()
        }
    }
    Box(Modifier.fillMaxSize().safeDrawingPadding()) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                WebView(context).apply {
                    // Compose can measure a full-size child while WebView
                    // still reports zero CSS height for WRAP_CONTENT.
                    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
                    bridge.bind(this)
                    setBackgroundColor(android.graphics.Color.rgb(11, 10, 16))
                    settings.apply {
                        javaScriptEnabled = true
                        allowFileAccess = false
                        allowContentAccess = false
                        setGeolocationEnabled(false)
                        mediaPlaybackRequiresUserGesture = false
                        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    }
                    webChromeClient =
                        object : WebChromeClient() {
                            override fun onPermissionRequest(p: PermissionRequest) {
                                if (permission != null) {
                                    p.deny()
                                    return
                                }
                                authorize(context, bridge, p) { needed ->
                                    permission = p
                                    prompt.launch(needed)
                                }
                            }

                            override fun onPermissionRequestCanceled(p: PermissionRequest) {
                                if (permission === p) permission = null
                            }
                        }
                    webViewClient =
                        object : WebViewClient() {
                            override fun onReceivedHttpAuthRequest(
                                view: WebView, handler: HttpAuthHandler, host: String, realm: String,
                            ) {
                                bridge.videoRoute.authenticate(host, realm, handler)
                            }

                            override fun onRenderProcessGone(
                                v: WebView,
                                detail: RenderProcessGoneDetail,
                            ): Boolean {
                                bridge.rendererStopped(v)
                                return true
                            }

                            override fun shouldOverrideUrlLoading(
                                v: WebView,
                                r: WebResourceRequest,
                            ) =
                                r.isForMainFrame || r.method != "GET" ||
                                    !playerFrame(r.url.toString())

                            private val loadingBundle = AtomicBoolean(true)

                            // POST navigations do not go through shouldOverrideUrlLoading.
                            // Permit HTTPS media resources inside a provider frame, but
                            // never load a network document as the app or at the app origin.
                            override fun shouldInterceptRequest(
                                v: WebView,
                                r: WebResourceRequest,
                            ): WebResourceResponse? {
                                val uri = r.url
                                fun blocked() = WebResourceResponse("text/plain", "UTF-8", null)
                                if (r.isForMainFrame) {
                                    if (!loadingBundle.get() || r.method != "GET") return blocked()
                                    return when {
                                        uri.scheme == "data" -> null
                                        uri.toString() == ROOM_URL ->
                                            WebResourceResponse(
                                                "text/html",
                                                "UTF-8",
                                                context.assets.open("call.html"),
                                            )
                                        else -> blocked()
                                    }
                                }
                                if (uri.host.equals(BuildConfig.APPLICATION_ID, ignoreCase = true))
                                    return bridge.video(v, r) ?: blocked()
                                if (uri.scheme != "https" && uri.scheme != "data") return blocked()
                                val frame =
                                    r.requestHeaders.orEmpty().entries.any { (key, value) ->
                                        key.equals("Sec-Fetch-Dest", ignoreCase = true) &&
                                            value in setOf("iframe", "frame", "document")
                                    }
                                if (frame && (r.method != "GET" || !playerFrame(uri.toString())))
                                    return blocked()
                                return null
                            }

                            override fun onPageStarted(
                                v: WebView,
                                url: String,
                                icon: android.graphics.Bitmap?,
                            ) {
                                bridge.navigationStarted(v)
                            }

                            override fun onPageFinished(v: WebView, url: String) {
                                if (url == ROOM_URL && loadingBundle.compareAndSet(true, false))
                                    bridge.attach(v)
                            }
                        }
                    val html =
                        context.assets.open("call.html").bufferedReader().use { it.readText() }
                    loadDataWithBaseURL(ROOM_URL, html, "text/html", "UTF-8", ROOM_URL)
                }
            },
        )
    }
}
