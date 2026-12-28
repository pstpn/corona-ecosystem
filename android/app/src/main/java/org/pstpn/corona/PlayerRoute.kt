package org.pstpn.corona

import androidx.core.net.toUri
import android.webkit.HttpAuthHandler
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import java.util.concurrent.Executor

// The call WebView uses the same server as the signed-in workspace. Its
// override must never include the native API, the LAN or unrelated websites.
internal class PlayerRoute {
    private data class Grant(val host: String, val user: String, val ticket: String)
    private var grant: Grant? = null
    private val direct = Executor { it.run() }

    fun configure(origin: String, data: Obj): Boolean {
        close()
        val server = origin.toUri()
        val host = server.host ?: return false
        val port = data.optInt("port")
        val user = data.optString("user")
        val ticket = data.optString("ticket")
        if (server.scheme != "https" || !host.matches(Regex("[a-z0-9.-]+")) ||
            port !in 1..65535 || !user.matches(Regex("[0-9]{1,19}[.][A-Za-z0-9_-]{1,48}")) ||
            !ticket.matches(Regex("[A-Za-z0-9_-]{43}")) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS)
        ) return false
        return runCatching {
            val builder = ProxyConfig.Builder()
                .addProxyRule("https://$host:$port", ProxyConfig.MATCH_HTTPS)
                .setReverseBypassEnabled(true)
            for (name in listOf(
                "youtube-nocookie.com", "youtube.com", "googlevideo.com", "ytimg.com",
                "youtubei.googleapis.com", "vimeo.com", "vimeocdn.com", "rutube.ru",
                "rutubelist.ru", "vkvideo.ru", "vk.com", "vk.ru", "vkuser.net", "vk-cdn.net",
            )) {
                builder.addBypassRule(name)
                builder.addBypassRule("*.$name")
            }
            ProxyController.getInstance().setProxyOverride(builder.build(), direct) {}
            grant = Grant(host, user, ticket)
            true
        }.getOrDefault(false)
    }

    fun authenticate(host: String, realm: String, handler: HttpAuthHandler) {
        val active = grant
        if (active != null && active.host == host && realm == "Corona Video")
            handler.proceed(active.user, active.ticket)
        else handler.cancel()
    }

    fun close() {
        if (grant == null) return
        grant = null
        if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE))
            ProxyController.getInstance().clearProxyOverride(direct) {}
    }
}
