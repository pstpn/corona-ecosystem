package org.pstpn.corona

import android.annotation.SuppressLint
import android.content.Context
import android.util.Base64
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.*
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response

private const val speechOrigin = "https://speech.corona.invalid"
private const val modelPrefix =
    "https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models/"

internal fun speechResource(url: String): Boolean =
    url.startsWith(modelPrefix) &&
        when (url.removePrefix(modelPrefix)) {
            "silero_vad.onnx.gz", "tinylid.bin.gz", "en-ru-uk.tzf.gz" -> true
            else -> false
        }

// The normal authenticated client is the only one that can fetch an
// attachment. A cancelled request closes the socket even during a read.
internal suspend fun Service.recording(path: String, size: Long): ByteArray =
    suspendCancellableCoroutine { continuation ->
        require(size in 1..attachmentLimit)
        val operation = playbackRequest(path, null)
        operation.timeout().timeout(60, TimeUnit.SECONDS)
        continuation.invokeOnCancellation { operation.cancel() }
        operation.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    continuation.resumeWith(Result.failure(e))
                }

                override fun onResponse(call: Call, response: Response) {
                    continuation.resumeWith(
                        runCatching {
                            response.use {
                                if (!it.isSuccessful || it.body.contentLength() != size)
                                    throw IOException()
                                it.body.bytes()
                            }
                        }
                    )
                }
            }
        )
    }

internal class SpeechInputFailure(val code: String) : IOException()

internal data class SpeechEvent(
    val type: String,
    val code: String = "",
    val percent: Int = 0,
    val language: String = "",
    val text: String = "",
)

// Created on demand, never during startup or ordinary message rendering.
// One hidden page per active chat keeps a warm model for quick follow-ups.
internal class SpeechEngine(private val context: Context, private val scope: CoroutineScope) {
    enum class Operation { STATUS, INSTALL, FORGET, TRANSCRIBE }

    private class Work(
        val id: Int,
        val language: String,
        val operation: Operation,
        var read: (suspend () -> ByteArray)?,
        val receive: (SpeechEvent) -> Unit,
    )

    private var serial = 0
    private var page: WebView? = null
    private var ready = false
    private var current: Work? = null
    private var transfer: Job? = null
    private var timer: Job? = null

    fun run(
        operation: Operation,
        language: String = "auto",
        read: (suspend () -> ByteArray)? = null,
        receive: (SpeechEvent) -> Unit,
    ) {
        cancel()
        val work = Work(++serial, language, operation, read, receive)
        current = work
        armTimer()
        if (ready) {
            start(work)
            return
        }
        transfer = scope.launch {
            try {
                val html = withContext(Dispatchers.IO) { bundledPage() }
                if (current === work) open(html)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (current === work) fail("engine")
            }
        }
    }

    private fun bundledPage(): String {
        fun text(file: String) = context.assets.open(file).bufferedReader().use { it.readText() }
        val wasm = context.assets.open("tinyasr.wasm").use { it.readBytes() }
        return text("native.html")
            .replace("/* BUNDLED_CLIENT */", text("client.js"))
            .replace("/* BUNDLED_BRIDGE */", text("bridge.js"))
            .replace("BUNDLED_WORKER", text("worker.js"))
            .replace("BUNDLED_WASM", Base64.encodeToString(wasm, Base64.NO_WRAP))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(html: String) {
        val browser = WebView(context)
        page = browser
        browser.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            loadsImagesAutomatically = false
        }
        val initial = AtomicReference(html.toByteArray())
        browser.webViewClient =
            object : WebViewClient() {
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = true

                override fun shouldInterceptRequest(
                    v: WebView,
                    r: WebResourceRequest,
                ): WebResourceResponse? {
                    if (r.isForMainFrame && r.method == "GET" && r.url.toString() == "$speechOrigin/") {
                        initial.getAndSet(null)?.let { data ->
                            return WebResourceResponse(
                                "text/html", "UTF-8", 200, "OK",
                                mapOf("Cache-Control" to "no-store"), data.inputStream()
                            )
                        }
                    }
                    if (
                        !r.isForMainFrame && r.method == "GET" &&
                            (r.url.scheme == "blob" || speechResource(r.url.toString()))
                    ) return null
                    return WebResourceResponse("text/plain", "UTF-8", null)
                }

                override fun onPageFinished(v: WebView, url: String) {
                    if (v !== page || ready) return
                    v.evaluateJavascript("typeof window.coronaSpeech === 'object'") { ok ->
                        if (v === page && ok != "true") fail("unsupported")
                    }
                }

                override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
                    if (v === page) fail("engine")
                    return true
                }
            }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                browser, "CoronaSpeechHost", setOf(speechOrigin)
            ) { view, message, origin, main, _ ->
                if (page === view && main && origin.toString().trimEnd('/') == speechOrigin) {
                    val body = message.data
                    if (body != null && body.length <= 256 * 1024) {
                        runCatching { Obj(body) }.getOrNull()?.let { handle(it) }
                    }
                }
            }
            browser.loadUrl("$speechOrigin/")
        } else {
            fail("unsupported")
        }
    }

    private fun start(work: Work) {
        val language = Obj.quote(work.language)
        val action = Obj.quote(work.operation.name.lowercase())
        page?.evaluateJavascript(
            "window.coronaSpeech.begin(" + work.id + "," + language + "," + action + ")",
            null,
        )
    }

    private fun handle(data: Obj) {
        val id = data.optInt("id", -1)
        val type = data.text("type")
        if (type == "ready" && id == 0 && !ready) {
            ready = true
            current?.let { start(it) }
            return
        }
        val work = current ?: return
        if (!ready || work.id != id) return
        armTimer()
        when (type) {
            "read" -> {
                if (work.operation != Operation.TRANSCRIBE) return
                val read = work.read ?: return
                work.read = null
                transfer = scope.launch {
                    try {
                        val bytes = read()
                        val seconds = withContext(Dispatchers.IO) { recordingDuration(bytes) }
                        if (current !== work) return@launch
                        if (seconds > 600.0) {
                            fail("long")
                            return@launch
                        }
                        val step = 128 * 1024
                        for (offset in bytes.indices step step) {
                            // One block in flight. Backpressure also gives a tap
                            // on Cancel the next turn of the UI event loop.
                            val block = withContext(Dispatchers.Default) {
                                Base64.encodeToString(
                                    bytes, offset, minOf(step, bytes.size - offset), Base64.NO_WRAP,
                                )
                            }
                            feed(work, block)
                        }
                        feed(work, "", seconds)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: SpeechInputFailure) {
                        if (current === work) fail(e.code)
                    } catch (_: Exception) {
                        if (current === work) fail("file")
                    }
                }
            }
            "preparing", "download", "reading", "recognizing" ->
                work.receive(SpeechEvent(type, percent = data.optInt("percent").coerceIn(0, 100)))
            "error", "cleared", "installed", "missing", "result" -> {
                finish()
                work.receive(
                    SpeechEvent(type, data.text("code"), language = data.text("language"), text = data.text("text"))
                )
            }
        }
    }

    private suspend fun feed(work: Work, base64: String, seconds: Double = 0.0) {
        val browser = page ?: throw CancellationException()
        if (current !== work) throw CancellationException()
        suspendCancellableCoroutine { completion ->
            browser.evaluateJavascript(
                "window.coronaSpeech.feed(" + work.id + ",'" + base64 + "'," + seconds + ")"
            ) { answer ->
                if (answer == "true") completion.resumeWith(Result.success(Unit))
                else completion.resumeWith(Result.failure(IOException()))
            }
        }
    }

    private fun armTimer() {
        timer?.cancel()
        val work = current
        timer = scope.launch {
            delay(when {
                work == null -> 45000L
                !ready -> 12000L
                else -> 95000L
            })
            if (current === work) {
                if (work == null) close() else fail("engine")
            }
        }
    }

    private fun fail(code: String) {
        val work = current
        close()
        work?.receive?.invoke(SpeechEvent("error", code))
    }

    private fun finish() {
        current = null
        transfer?.cancel()
        transfer = null
        armTimer()
    }

    fun cancel() {
        val work = current ?: return
        if (!ready) {
            close()
            return
        }
        page?.evaluateJavascript("window.coronaSpeech.cancel(" + work.id + ")", null)
        finish()
    }

    fun close() {
        current = null
        timer?.cancel()
        timer = null
        transfer?.cancel()
        transfer = null
        ready = false
        val old = page
        page = null
        old?.destroy()
    }
}
