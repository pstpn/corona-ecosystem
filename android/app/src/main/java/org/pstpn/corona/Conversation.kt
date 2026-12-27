package org.pstpn.corona

import android.Manifest
import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Rect
import android.os.SystemClock
import android.util.Rational
import android.view.View
import android.view.ViewGroup.LayoutParams
import android.webkit.*
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewModelScope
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
fun Calls(hub: Hub) {
    var selected by remember(hub.space.id) { mutableLongStateOf(hub.rid) }
    var menu by remember { mutableStateOf(false) }
    val current = hub.rooms.find { it.id == selected } ?: hub.rooms.firstOrNull()
    LaunchedEffect(hub.space.id) { hub.getCalls() }
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = outer,
        verticalArrangement = Arrangement.spacedBy(13.dp),
    ) {
        item {
            CallRibbon(
                active =
                    hub.tab == Destination.Calls &&
                        hub.screen.isEmpty() &&
                        !hub.searching &&
                        hub.callTarget == null
            )
            if (hub.direct || hub.rooms.size <= 1) {
                Text(
                    if (hub.direct) hub.space.name
                    else "# " + (current?.name ?: localCopy("Channel")),
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.padding(vertical = 8.dp),
                )
            } else
                Box {
                    TextButton(onClick = { menu = true }) {
                        Text(
                            if (hub.direct) hub.space.name
                            else "# " + (current?.name ?: localCopy("Channel"))
                        )
                        Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.size(19.dp))
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        hub.rooms.forEach { r ->
                            DropdownMenuItem(
                                text = { Text("# " + r.name) },
                                trailingIcon = {
                                    if (r.id == current?.id)
                                        Icon(Icons.Outlined.Check, localCopy("Current"))
                                },
                                onClick = {
                                    selected = r.id
                                    menu = false
                                },
                            )
                        }
                    }
                }
        }
        item {
            val entry = current?.let { hub.callEntry(it) } ?: CallEntry.Unavailable
            val enabled = entry != CallEntry.Unavailable
            val live =
                hub.calls.firstOrNull {
                    it.optLong("room") == current?.id && it.optLong("space") == hub.space.id
                }
            if (live != null) {
                Text(
                    live.list("peers").joinToString(", ") { it.name },
                    color = Quiet,
                    maxLines = 2,
                    modifier = Modifier.padding(bottom = 16.dp),
                )
            }
            val ongoing = hub.callTarget
            if (ongoing != null && (!enabled || hub.calls.any { it.callPath != ongoing.path }))
                Text(
                    localCopy("End this call before joining another."),
                    color = Quiet,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(bottom = 16.dp),
                )
            else if (hub.callTarget == null && live == null)
                hub.serverRings?.let { available ->
                    val hint =
                        when {
                            !available ->
                                "Others must join from Calls. Update the server to ring them."
                            hub.direct -> "Only your contact will ring."
                            else -> "Join quietly or invite someone to ring them."
                        }
                    Text(
                        localCopy(hint),
                        color = Quiet,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(bottom = 16.dp),
                    )
                }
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
                        if (entry == CallEntry.Restore) "Return to call"
                        else if (live != null) "Join call"
                        else if (hub.direct) "Call" else "Start call"
                    ),
                    style = MaterialTheme.typography.titleMedium,
                )
            }
            if (hub.callTarget == null)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(
                        onClick = { current?.let { hub.call(it, "listen") } },
                        modifier = Modifier.weight(1f).heightIn(min = 48.dp),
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
                        modifier = Modifier.weight(1.2f).heightIn(min = 48.dp),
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
        }
        item {
            HorizontalDivider(Modifier.padding(vertical = 9.dp))
            if (hub.calls.isNotEmpty())
                Text(localCopy("Live now"), style = MaterialTheme.typography.titleLarge)
        }
        if (hub.callTarget == null && hub.calls.isEmpty() && hub.missed.isEmpty())
            item { Text(localCopy("No active calls"), color = Quiet) }
        items(hub.calls) { call ->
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
                        localCopy(if (entry == CallEntry.Restore) "Return to call" else "Join"),
                        color = Iris,
                    )
            }
        }
        if (hub.missed.isNotEmpty())
            item { Text(localCopy("Missed calls"), style = MaterialTheme.typography.titleLarge) }
        items(hub.missed) { call -> MissedCallRow(hub, call) }
        items(hub.events.filter { it.end > System.currentTimeMillis() }.take(2)) {
            EventRow(hub, it)
        }
    }
}

private const val ROOM_URL = "https://room.corona.invalid/"

private class Signals(val hub: Hub, val route: CallTarget) {
    var view: WebView? = null
    val display = ScreenShare { view }
    var activity: MainActivity? = null
    private var leave: Obj? = null
    private val ended = AtomicBoolean(false)
    private var renewal: Job? = null
    private var lastPoll = 0L
    private val audio = CallAudio(hub.getApplication()) { finish() }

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

    private fun releaseAudio() {
        display.stop()
        renewal?.cancel()
        renewal = null
        audio.close()
    }

    fun close() {
        if (ended.getAndSet(true)) return
        releaseAudio()
        leave?.let { payload ->
            hub.viewModelScope.launch {
                runCatching { route.service.api(route.path, "POST", payload) }
            }
        }
        view = null
    }

    @android.webkit.JavascriptInterface
    fun displayResult(token: Int, ok: Boolean) {
        if (!ended.get()) hub.viewModelScope.launch { display.complete(token, ok) }
    }

    @android.webkit.JavascriptInterface
    fun request(raw: String) {
        if (raw.length > 68000 || ended.get()) return
        val packet = runCatching { Obj(raw) }.getOrNull() ?: return
        val id = packet.optInt("id")
        val params = packet.optJSONObject("body") ?: return
        val action = params.text("action")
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
            if (ended.get()) return@launch
            if (action == "close") {
                finish()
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
            val answer =
                try {
                    val result =
                        if (action == "picture") {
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
                    if (!ended.get() && leave != null && (action == "join" || action == "media")) {
                        audio.update(params.optBoolean("mic"))
                    }
                    if (action == "leave") {
                        leave = null
                        releaseAudio()
                    }
                    json("data" to result)
                } catch (e: Exception) {
                    json(
                        "error" to (e.message ?: localCopy("Connection lost")),
                        "code" to ((e as? ServiceError)?.code ?: 0),
                    )
                }
            if (!ended.get())
                view?.evaluateJavascript(
                    "complete($id,JSON.parse(" + JSONObject.quote(answer.toString()) + "))",
                    null,
                )
        }
    }
}

private fun WebView.attachRoom(signals: Signals) {
    addJavascriptInterface(signals, "CoronaAndroid")
}

private fun authorize(ctx: Context, p: PermissionRequest, ask: ((Array<String>) -> Unit)?) {
    if (p.origin.toString().trimEnd('/') != ROOM_URL.trimEnd('/') || p.resources.isEmpty()) {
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
    var permission by remember { mutableStateOf<PermissionRequest?>(null) }
    val prompt =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            permission?.let { authorize(ctx, it, null) }
            permission = null
        }
    key(bridge) {
        val picker =
            rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
                result ->
                bridge.display.result(result.resultCode, result.data)
            }
        DisposableEffect(bridge) {
            bridge.display.showPicker = { picker.launch(it) }
            onDispose { bridge.display.showPicker = null }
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
            old?.removeJavascriptInterface("CoronaAndroid")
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
                    bridge.view = this
                    setBackgroundColor(android.graphics.Color.rgb(11, 10, 16))
                    settings.apply {
                        javaScriptEnabled = true
                        allowFileAccess = false
                        allowContentAccess = false
                        mediaPlaybackRequiresUserGesture = false
                        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    }
                    webChromeClient =
                        object : WebChromeClient() {
                            override fun onPermissionRequest(p: PermissionRequest) {
                                authorize(context, p) { needed ->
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
                            ) = true

                            override fun onPageFinished(v: WebView, url: String) {
                                if (bridge.view !== v) return
                                if (url == ROOM_URL || url == "about:blank") {
                                    if (hub.minimized)
                                        v.evaluateJavascript("window.collapseCall?.()", null)
                                    v.evaluateJavascript(
                                        "ready(" +
                                            JSONObject.quote(d.name) +
                                            "," +
                                            JSONObject.quote(d.mode) +
                                            "," +
                                            JSONObject.quote(d.invite) +
                                            ",true," +
                                            JSONObject.quote(
                                                if (d.service.origin.startsWith("https://"))
                                                    d.service.origin
                                                else ""
                                            ) +
                                            ")",
                                        null,
                                    )
                                }
                            }
                        }
                    // The WebView never navigates to the host. It runs only the bundled,
                    // network-free UI.
                    attachRoom(bridge)
                    val html =
                        context.assets.open("call.html").bufferedReader().use { it.readText() }
                    loadDataWithBaseURL(ROOM_URL, html, "text/html", "UTF-8", null)
                }
            },
        )
    }
}
