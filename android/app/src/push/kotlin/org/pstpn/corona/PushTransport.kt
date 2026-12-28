package org.pstpn.corona

import android.app.Application
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.*

internal object PushTransport {
    val available = true

    private val pending = AtomicReference<CompletableDeferred<String?>?>()

    suspend fun installation(): String? {
        val result = CompletableDeferred<String?>()
        if (!pending.compareAndSet(null, result)) return pending.get()?.await()
        return try {
            FirebaseMessaging.getInstance().register().addOnFailureListener {
                result.complete(null)
            }
            withTimeoutOrNull(10000) { result.await() }
        } finally {
            pending.compareAndSet(result, null)
            result.complete(null)
        }
    }

    fun received(id: String) = pending.get()?.complete(id) == true
}

class PushMessages : FirebaseMessagingService() {
    override fun onRegistered(installationId: String) {
        if (PushTransport.received(installationId)) return
        val app = applicationContext as Application
        val alerts = PhoneNotifications(app)
        if (!alerts.enabled) return
        // FCM may renew the installation while the app is closed.
        runCatching {
            runBlocking(Dispatchers.IO) {
                withTimeout(7000) {
                    Credentials(app).read()?.let { alerts.register(it, installationId) }
                }
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        PhoneNotifications(applicationContext as Application).receive(message.data)
    }
}
