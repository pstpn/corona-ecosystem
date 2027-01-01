package org.pstpn.corona

import android.app.Application
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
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
private val network =
    OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(50, TimeUnit.SECONDS)
        .writeTimeout(180, TimeUnit.SECONDS)
        .build()

data class InvitationPreview(val code: String, val spaceId: Long)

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

    suspend fun previewInvitation(code: String): InvitationPreview? {
        if (code.isBlank()) return null
        return try {
            val result = query("/preview", json("invite" to code))
            InvitationPreview(code, result.id)
        } catch (error: ServiceError) {
            if (error.code != 404) throw error
            null
        }
    }

    private fun authenticated(path: String): Request.Builder {
        val req =
            Request.Builder().url(endpoint + "/api/v1" + path).header("X-Corona-Client", "native")
        if (token.isNotEmpty()) req.header("Authorization", "Bearer $token")
        return req
    }

    fun request(path: String, method: String = "GET", payload: RequestBody? = null): Call =
        transport.newCall(authenticated(path).method(method, payload).build())

    internal fun uploadRequest(path: String, body: RequestBody, audio: AudioPreview?): Call {
        val request = authenticated(path).post(body)
        if (audio != null) {
            request.header("X-Corona-Audio-Duration-Ms", audio.durationMs.toString())
            audio.waveform?.let { request.header("X-Corona-Audio-Waveform", it) }
        }
        return transport.newCall(request.build())
    }

    internal fun playbackRequest(path: String, range: String?): Call {
        val request = authenticated(path).header("Accept-Encoding", "identity")
        if (range != null) request.header("Range", range)
        return transport.newCall(request.build())
    }

    internal fun watchDemand(path: String, data: Obj): Call =
        request(path, "POST", data.toString().toRequestBody(contentType))

    fun body(res: Response): ResponseBody {
        if (!res.isSuccessful) {
            val message = runCatching { Obj(res.body.string()).optString("error") }.getOrNull()
            throw ServiceError(
                res.code,
                localCopy(message?.takeIf { it.isNotBlank() } ?: "Server returned an error."),
            )
        }
        return res.body
    }

    // Read-only requests, including search, may be superseded while a slow host
    // is still responding. Cancel the socket as well as discarding its result.
    internal suspend fun query(path: String, data: Obj? = null): Obj =
        suspendCancellableCoroutine { continuation ->
            val operation =
                if (data == null) request(path)
                else request(path, "POST", data.toString().toRequestBody(contentType))
            continuation.invokeOnCancellation { operation.cancel() }
            operation.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        continuation.resumeWith(Result.failure(e))
                    }

                    override fun onResponse(call: Call, response: Response) {
                        continuation.resumeWith(
                            runCatching { response.use { Obj(body(it).string()) } }
                        )
                    }
                }
            )
        }

    suspend fun api(path: String, method: String = "GET", data: Obj = Obj()): Obj =
        withContext(Dispatchers.IO) {
            val payload =
                if (method == "GET" || (method == "DELETE" && data.length() == 0)) null
                else data.toString().toRequestBody(contentType)
            val operation = request(path, method, payload)
            if (path.endsWith("/call")) {
                when (data.text("action")) {
                    "poll" -> operation.timeout().timeout(18, TimeUnit.SECONDS)
                    "signal" -> operation.timeout().timeout(7, TimeUnit.SECONDS)
                }
            }
            operation.execute().use { Obj(body(it).string()) }
        }
}

internal class Credentials(app: Application) {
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

    fun read(): Service? =
        runCatching {
                val data =
                    Base64.decode(prefs.getString("session", null) ?: return null, Base64.NO_WRAP)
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
        check(prefs.edit().putString("session", encoded).commit()) {
            localCopy("Session could not be saved.")
        }
    }

    fun clear() {
        prefs.edit { clear() }
    }
}
