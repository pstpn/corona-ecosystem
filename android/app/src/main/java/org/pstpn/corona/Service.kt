package org.pstpn.corona

import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.compose.runtime.*
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.IOException
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONObject

typealias Obj = JSONObject

fun json(vararg entries: Pair<String, Any>): Obj = Obj(mapOf(*entries))

fun Obj.list(key: String): List<Obj> {
    val items = optJSONArray(key) ?: return emptyList()
    return List(items.length()) { items.getJSONObject(it) }
}

val Obj.id
    get() = optLong("id")
val Obj.name
    get() = optString("name")
val Obj.title
    get() = optString("title")
val Obj.start
    get() = optLong("start")
val Obj.end
    get() = optLong("end")
val Obj.picture
    get() = optString("mime") in setOf("image/jpeg", "image/gif", "image/png", "image/webp")

fun Obj.text(key: String) = if (isNull(key)) "" else getString(key)

class ServiceError(val code: Int, description: String) : IOException(description)

private const val KEY_ALIAS = "CoronaSession"
private val contentType = "application/json; charset=utf-8".toMediaType()
private val binaryType = "application/octet-stream".toMediaType()
private val network =
    OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(50, TimeUnit.SECONDS)
        .writeTimeout(180, TimeUnit.SECONDS)
        .build()

class Service(val origin: String, val token: String = "") {
    val nearby = origin.startsWith("corona://")
    val endpoint =
        if (nearby) "https://" + origin.removePrefix("corona://").substringBefore('/') else origin
    val invitations = if (nearby) origin else origin + "/join"
    private val transport =
        if (!nearby) network
        else {
            val anchor = anchor(origin.substringAfterLast('/'))
            val store =
                KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                    load(null, null)
                    setCertificateEntry("paired", anchor)
                }
            val factory =
                TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
                    init(store)
                }
            val trust = factory.trustManagers.filterIsInstance<X509TrustManager>().single()
            val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
            network.newBuilder().sslSocketFactory(context.socketFactory, trust).build()
        }

    companion object {
        private fun anchor(encoded: String): X509Certificate {
            require(encoded.length in 100..3000) { localCopy("Check your Nearby code.") }
            val bytes =
                Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
            val cert =
                CertificateFactory.getInstance("X.509").generateCertificate(bytes.inputStream())
                    as X509Certificate
            cert.checkValidity()
            require(cert.basicConstraints >= 0) { localCopy("Invalid Nearby code.") }
            return cert
        }

        fun local(host: String): Boolean {
            val ip = host.split(".").mapNotNull { it.toIntOrNull() }
            return ip.size == 4 &&
                ip.all { it in 0..255 } &&
                (ip[0] == 10 ||
                    ip[0] == 127 ||
                    ip[0] == 192 && ip[1] == 168 ||
                    ip[0] == 172 && ip[1] in 16..31)
        }

        fun address(raw: String): Pair<String, String> {
            val text = raw.trim()
            if (text.startsWith("corona://")) {
                val u =
                    ("https://" + text.removePrefix("corona://")).toHttpUrlOrNull()
                        ?: error(localCopy("Copy the full Nearby code."))
                require(
                    local(u.host) &&
                        u.username.isEmpty() &&
                        u.password.isEmpty() &&
                        u.query == null &&
                        u.pathSegments.size == 1
                ) {
                    localCopy("Check your Nearby code.")
                }
                anchor(u.pathSegments[0])
                return ("corona://" + u.host + ":" + u.port + "/" + u.pathSegments[0]) to
                    u.fragment.orEmpty()
            }
            val u =
                (if (text.contains("://")) text else "https://" + text).toHttpUrlOrNull()
                    ?: error(localCopy("Enter the full server address."))
            require(
                u.username.isEmpty() &&
                    u.password.isEmpty() &&
                    (u.isHttps || u.host == "127.0.0.1" || u.host == "localhost")
            ) {
                localCopy("Use an HTTPS address or a local test server.")
            }
            return u.newBuilder()
                .encodedPath("/")
                .query(null)
                .fragment(null)
                .build()
                .toString()
                .trimEnd('/') to u.fragment.orEmpty()
        }
    }

    fun request(path: String, method: String = "GET", payload: RequestBody? = null): Call {
        val req =
            Request.Builder().url(endpoint + "/api/v1" + path).header("X-Corona-Client", "native")
        if (token.isNotEmpty()) req.header("Authorization", "Bearer $token")
        return transport.newCall(req.method(method, payload).build())
    }

    fun body(res: Response): ResponseBody {
        if (!res.isSuccessful) {
            val message = runCatching { Obj(res.body.string()).optString("error") }.getOrNull()
            throw ServiceError(res.code, localCopy(message?.takeIf { it.isNotBlank() } ?: "Server returned an error."))
        }
        return res.body
    }

    suspend fun api(path: String, method: String = "GET", data: Obj = Obj()): Obj =
        withContext(Dispatchers.IO) {
            val payload =
                if (method == "GET" || method == "DELETE") null
                else data.toString().toRequestBody(contentType)
            request(path, method, payload).execute().use { Obj(body(it).string()) }
        }
}

private class Credentials(app: Application) {
    private val prefs = app.getSharedPreferences("access", 0)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let {
            return it
        }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return gen.generateKey()
    }

    fun read(): Service? = runCatching {
        val data = Base64.decode(prefs.getString("session", null) ?: return null, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data.copyOfRange(0, 12)))
        val values = Obj(String(c.doFinal(data.copyOfRange(12, data.size)), Charsets.UTF_8))
        Service(values.getString("origin"), values.getString("token"))
    }
        .getOrNull()

    // Callers must see a failed disk write. The KTX helper discards the commit result.
    @android.annotation.SuppressLint("UseKtx")
    fun save(client: Service) {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val plain =
            json("origin" to client.origin, "token" to client.token).toString().toByteArray()
        val encoded = Base64.encodeToString(c.iv + c.doFinal(plain), Base64.NO_WRAP)
        check(prefs.edit().putString("session", encoded).commit()) { localCopy("Session could not be saved.") }
    }

    fun clear() {
        prefs.edit { clear() }
    }
}

class Hub(private val app: Application) : AndroidViewModel(app) {
    private val vault = Credentials(app)
    var service by mutableStateOf(vault.read())
        private set

    val client
        get() = service ?: error(localCopy("Sign in first."))

    var calls by mutableStateOf(listOf<Obj>())
    var callTarget by mutableStateOf<CallTarget?>(null)
    var searching by mutableStateOf(false)
    var locate by mutableLongStateOf(0)
    var me by mutableStateOf(Obj())
    var spaces by mutableStateOf(listOf<Obj>())
    var snapshot by mutableStateOf(Obj())
    var chats by mutableStateOf(listOf<Obj>())
    var rid by mutableLongStateOf(0)
    var tab by mutableIntStateOf(0)
    var screen by mutableStateOf("")
    var selected by mutableStateOf(Obj())
    var problem by mutableStateOf("")
    var reply by mutableStateOf<Obj?>(null)
    var ticket by mutableStateOf("")
    var busy by mutableStateOf(false)
    var online by mutableStateOf(true)
    var older by mutableStateOf(false)
    private var revision = 0
    private var lastGroupSync = 0L
    private var conversation = 0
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

    private fun forget() {
        stop()
        revision++
        conversation++
        vault.clear()
        calls = emptyList()
        callTarget = null
        searching = false
        locate = 0
        service = null
        me = Obj()
        spaces = emptyList()
        snapshot = Obj()
        chats = emptyList()
        rid = 0
        tab = 0
        screen = ""
        selected = Obj()
        ticket = ""
        reply = null
        online = true
    }

    fun logout() {
        val old = service
        forget()
        viewModelScope.launch { runCatching { old?.api("/logout", "POST") } }
    }

    fun call(target: Obj, mode: String = "") {
        if (paused) {
            problem = localCopy("Resume this conversation to call.")
            return
        }
        callTarget =
            CallTarget(
                "$path/rooms/" + target.id + "/call",
                if (direct) space.name else "#" + target.name,
                client,
                mode,
            )
    }

    suspend fun getCalls() {
        if (space.id == 0L) {
            calls = emptyList()
            return
        }
        val route = path
        val result = runCatching { client.api("/calls").list("calls") }.getOrNull() ?: return
        if (route == path) calls = result
    }

    fun begin() {
        if (service == null || watch?.isActive == true) return
        val current = client
        watch = viewModelScope.launch {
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
                                    if (evt.text("kind") == "call") getCalls()
                                    else if (
                                        evt.text("kind") == "message" &&
                                            evt.optLong("space") == space.id &&
                                            evt.optLong("room") == rid &&
                                            tab == 1
                                    )
                                        refresh(incremental = true)
                                    else if (evt.text("kind") != "ready") reload()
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
        val stamp = ++revision
        val profile = client.api("/me")
        if (revision != stamp) return
        me = profile.getJSONObject("user")
        spaces = profile.list("spaces")
        val id =
            if (target != 0L) target else if (space.id != 0L) space.id else local.getLong(key, 0)
        val new = spaces.firstOrNull { it.id == id } ?: spaces.firstOrNull()
        if (new == null) {
            callTarget = null
            calls = emptyList()
            searching = false
            snapshot = Obj()
            rid = 0
            chats = emptyList()
            screen = ""
            tab = 0
            return
        }
        val update = client.api("/spaces/" + new.id)
        if (stamp != revision) return
        if (new.id != space.id) {
            chats = emptyList()
            rid = 0
            screen = ""
            reply = null
            older = false
        }
        snapshot = update
        lastGroupSync = android.os.SystemClock.elapsedRealtime()
        if (paused) callTarget = null
        local.edit { putLong(key, new.id) }
        if (rooms.none { it.id == rid }) rid = rooms.firstOrNull()?.id ?: 0
        coroutineScope {
            launch { getCalls() }
            if (tab == 1) refresh()
        }
    }

    suspend fun refresh(before: Boolean = false, incremental: Boolean = false) {
        if (rid == 0L) return
        val stamp = ++conversation
        val url = channel
        val cursor =
            when {
                before && chats.isNotEmpty() -> "?before=" + chats.first().id
                incremental && chats.isNotEmpty() -> "?after=" + chats.last().id
                else -> ""
            }
        val page = client.api("$url/messages$cursor")
        if (stamp != conversation || channel != url) return
        val items = page.list("messages")
        if (before) {
            chats = items + chats
            older = page.optBoolean("more")
        } else if (incremental && cursor.isNotEmpty()) {
            chats = (chats + items).distinctBy { it.id }
            if (page.optBoolean("more")) refresh(incremental = true)
        } else if (
            page.optBoolean("more") && items.isNotEmpty() && chats.any { it.id == items.first().id }
        ) {
            chats = chats.takeWhile { it.id < items.first().id } + items
        } else {
            chats = items
            older = page.optBoolean("more")
        }
    }

    fun openTab(next: Int) {
        tab = next
        if (next == 1) run { refresh() }
        val stale = android.os.SystemClock.elapsedRealtime() - lastGroupSync > 30000L
        if (next == 0 && (!online || stale || space.id == 0L)) run { reload() }
    }

    fun openRoom(id: Long) {
        if (rid != id) {
            chats = emptyList()
            reply = null
            older = false
        }
        rid = id
        screen = ""
        openTab(1)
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
        val target = if (tab == 1) rid else rooms.firstOrNull()?.id ?: 0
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
