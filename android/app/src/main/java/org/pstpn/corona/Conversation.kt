package org.pstpn.corona

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.webkit.*
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.viewModelScope
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.*
import org.json.JSONObject

val Sky = Color(0xFF83CFFF)
val Jade = Color(0xFF69E4B7)
val Rose = Color(0xFFFF9DAF)
val Iris = Color(0xFFA4AFFF)
val productTones = listOf(Pearl, Sky, Jade, Rose, Iris)

data class CallTarget(val path: String, val name: String, val service: Service, val mode: String = "")

@Composable
fun Calls(h: Hub) {
    var selected by remember(h.space.id) { mutableLongStateOf(h.rid) }
    var menu by remember { mutableStateOf(false) }
    val current = h.rooms.find { it.id == selected } ?: h.rooms.firstOrNull()
    LaunchedEffect(h.space.id) { h.getCalls() }
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = outer,
        verticalArrangement = Arrangement.spacedBy(13.dp),
    ) {
        item {
            Glow(146, active = h.tab == 4 && h.screen.isEmpty() && !h.searching && h.callTarget == null)
            Box {
                TextButton(onClick = { menu = true }) {
                    Text(if (h.direct) h.space.name else "# " + (current?.name ?: localCopy("Channel")))
                    Icon(Icons.Outlined.ArrowDropDown, null)
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    h.rooms.forEach { r ->
                        DropdownMenuItem(
                            text = { Text("# " + r.name) },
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
            val enabled = !h.paused && current != null
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = { current?.let { h.call(it, "audio") } },
                    modifier = Modifier.weight(1f).heightIn(min = 52.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Iris, contentColor = Color.Black),
                    contentPadding = PaddingValues(10.dp),
                    enabled = enabled,
                ) {
                    Icon(Icons.Outlined.Phone, null, Modifier.size(19.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(localCopy("Audio only"))
                }
                OutlinedButton(
                    onClick = { current?.let { h.call(it, "video") } },
                    modifier = Modifier.weight(1f).heightIn(min = 52.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Iris),
                    contentPadding = PaddingValues(10.dp),
                    enabled = enabled,
                ) { Text(localCopy("With video")) }
            }
            TextButton(
                onClick = { current?.let { h.call(it, "listen") } },
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                enabled = enabled,
            ) { Text(localCopy("Listen only"), color = Quiet) }
        }
        item {
            HorizontalDivider(Modifier.padding(vertical = 9.dp))
            Text(localCopy("Live now"), style = MaterialTheme.typography.titleLarge)
        }
        if (h.calls.isEmpty()) item { Text(localCopy("No active calls"), color = Quiet) }
        items(h.calls) { call ->
            val route =
                "/spaces/" + call.optLong("space") + "/rooms/" + call.optLong("room") + "/call"
            Row(
                Modifier.fillMaxWidth()
                    .clickable { h.callTarget = CallTarget(route, call.text("label"), h.client) }
                    .padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(call.text("label"), fontWeight = FontWeight.Bold)
                    Text(call.list("peers").joinToString(", ") { it.name }, color = Quiet)
                }
                Text(localCopy("Join"), color = Iris)
            }
        }
        items(h.events.filter { it.end > System.currentTimeMillis() }.take(2)) { EventRow(h, it) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchSpace(h: Hub) {
    var query by remember { mutableStateOf("") }
    var related by remember { mutableStateOf(true) }
    var hits by remember { mutableStateOf(listOf<Obj>()) }
    var status by remember { mutableStateOf("") }
    LaunchedEffect(query, related, h.space.id) {
        hits = emptyList()
        if (query.isBlank()) {
            status = localCopy("Messages, files, people, channels and events in this space.")
            return@LaunchedEffect
        }
        status = localCopy("Searching…")
        delay(110)
        try {
            for (attempt in 0..5) {
                val response =
                h.client.api(
                    h.path + "/search",
                    "POST",
                    json("query" to query, "related" to related),
                )
                ensureActive()
                hits = response.list("results")
                if (response.optJSONObject("coverage")?.text("vectors") != "indexing" || attempt == 5) break
                if (hits.isNotEmpty()) status = ""
                delay(400L * (attempt + 1))
            }
            status = if (hits.isEmpty()) localCopy("No matches") else ""
        } catch (e: Exception) {
            if (e !is CancellationException) status = e.message ?: localCopy("Search unavailable")
        }
    }
    ModalBottomSheet(
        onDismissRequest = { h.searching = false },
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
        containerColor = ColorSheet,
    ) {
        Column(
            Modifier.fillMaxWidth().fillMaxHeight(.86f).padding(horizontal = 18.dp).imePadding()
        ) {
            Text(
                localCopy("Search") + " " + h.space.name,
                style = MaterialTheme.typography.titleLarge,
                maxLines = 2,
            )
            Field(localCopy("Search this space"), query, { query = it.take(180) })
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(related, { related = it })
                Text(localCopy("Related matches"))
            }
            if (status.isNotEmpty()) Text(status, color = Quiet)
            LazyColumn(Modifier.weight(1f)) {
                items(hits) { item ->
                    val type = item.text("kind")
                    val color =
                        when (type) {
                            "file" -> Jade
                            "event" -> Rose
                            "person" -> Pearl
                            else -> Sky
                        }
                    Column(
                        Modifier.fillMaxWidth()
                            .clickable {
                                h.searching = false
                                when (type) {
                                    "channel" -> h.openRoom(item.optLong("room"))
                                    "message" -> {
                                        h.openRoom(item.optLong("room"))
                                        h.locate = item.id
                                    }
                                    "file" ->
                                        h.files
                                            .find { it.id == item.id }
                                            ?.let {
                                                h.tab = 2
                                                h.panel("file", it)
                                            }
                                    "event" ->
                                        h.events
                                            .find { it.id == item.id }
                                            ?.let {
                                                h.tab = 3
                                                h.panel("event", it)
                                            }
                                    "person" -> h.panel("members")
                                }
                            }
                            .padding(vertical = 13.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text(item.title, fontWeight = FontWeight.Bold)
                        if (item.text("detail").isNotEmpty())
                            Text(item.text("detail"), maxLines = 3, color = Quiet)
                        Text(
                            when (type) {
                                "file" -> localCopy("File")
                                "message" -> localCopy("Message")
                                "person" -> localCopy("Member")
                                "event" -> localCopy("Event")
                                else -> localCopy("Channel")
                            } + (if (item.optBoolean("related")) " · " + localCopy("Related") else ""),
                            style = MaterialTheme.typography.labelMedium,
                            color = color,
                        )
                    }
                    HorizontalDivider()
                }
            }
        }
    }
}

private const val ROOM_URL = "https://room.corona.invalid/"

private class Signals(val h: Hub, val route: CallTarget) {
    var view: WebView? = null
    private var leave: Obj? = null
    private val ended = AtomicBoolean(false)

    fun close() {
        if (ended.getAndSet(true)) return
        leave?.let { payload ->
            h.viewModelScope.launch {
                runCatching { route.service.api(route.path, "POST", payload) }
            }
        }
        view = null
    }

    @android.webkit.JavascriptInterface
    fun request(raw: String) {
        if (raw.length > 68000 || ended.get()) return
        val packet = runCatching { Obj(raw) }.getOrNull() ?: return
        val id = packet.optInt("id")
        val params = packet.optJSONObject("body") ?: return
        val action = params.text("action")
        if (action !in setOf("join", "signal", "media", "poll", "leave", "close")) return
        h.viewModelScope.launch {
            if (action == "close") {
                h.callTarget = null
                return@launch
            }
            val answer =
                try {
                    val result = route.service.api(route.path, "POST", params)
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
                    }
                    if (action == "leave") leave = null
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
    val missing = required.filter {
        ctx.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
    }
    if (missing.isEmpty()) p.grant(p.resources)
    else if (ask != null) ask(missing.toTypedArray()) else p.deny()
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CallSurface(h: Hub, d: CallTarget) {
    val ctx = LocalContext.current
    val bridge = remember(d) { Signals(h, d) }
    var permission by remember { mutableStateOf<PermissionRequest?>(null) }
    val prompt =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            permission?.let { authorize(ctx, it, null) }
            permission = null
        }
    BackHandler { h.callTarget = null }
    DisposableEffect(bridge) {
        onDispose {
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
                            override fun shouldOverrideUrlLoading(
                                v: WebView,
                                r: WebResourceRequest,
                            ) = true

                            override fun onPageFinished(v: WebView, url: String) {
                                if (url == ROOM_URL || url == "about:blank")
                                    v.evaluateJavascript(
                                        "ready(" + JSONObject.quote(d.name) + "," + JSONObject.quote(d.mode) + ")",
                                        null,
                                    )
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
