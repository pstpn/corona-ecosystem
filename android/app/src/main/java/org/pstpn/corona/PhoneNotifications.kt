package org.pstpn.corona

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.content.edit
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.*

private const val RINGS = "calls"
private const val ACTIVITY = "activity"
private const val ACTION_OPEN = "org.pstpn.corona.OPEN"
private const val ACTION_ANSWER = "org.pstpn.corona.ANSWER"
private const val ACTION_DECLINE = "org.pstpn.corona.DECLINE"
private val routeFields = listOf("device", "kind", "space", "room", "id", "expires")

internal class PhoneNotifications(private val app: Application) {
    private val prefs = app.getSharedPreferences("alerts", Context.MODE_PRIVATE)
    private val system = app.getSystemService(NotificationManager::class.java)
    private val device
        get() = prefs.getString("device", "").orEmpty()

    val enabled
        get() = prefs.getBoolean("enabled", false)

    val ringing
        get() = prefs.getBoolean("ringing", true)

    companion object {
        @Volatile var foreground = false
    }

    fun allow(value: Boolean) {
        if (!value) {
            system.cancelAll()
            prefs.edit {
                remove("device")
                remove("nonce")
                remove("enabled")
            }
            return
        }
        prefs.edit {
            putString("device", UUID.randomUUID().toString())
            putString("nonce", UUID.randomUUID().toString())
            putBoolean("enabled", true)
        }
    }

    fun setRinging(value: Boolean) {
        prefs.edit { putBoolean("ringing", value) }
        if (!value)
            system.activeNotifications
                .filter { it.notification.channelId == RINGS }
                .forEach { system.cancel(it.tag, it.id) }
    }

    fun clear() {
        system.cancelAll()
        prefs.edit { clear() }
    }

    suspend fun unregister(client: Service) {
        if (device.isNotEmpty() && client.endpoint.startsWith("https://")) {
            try {
                client.api("/notifications", "DELETE", json("device" to device))
            } catch (e: ServiceError) {
                if (e.code != 404) throw e
            }
        }
    }

    suspend fun register(client: Service, newId: String? = null): Boolean {
        val installation = device
        if (
            !PushTransport.available ||
                !enabled ||
                installation.isEmpty() ||
                !client.origin.startsWith("https://")
        )
            return false
        if (!system.areNotificationsEnabled() || !client.api("/notifications").optBoolean("fcm"))
            return false
        val fid = newId ?: PushTransport.installation() ?: return false
        if (!enabled || installation != device) return false
        client.api(
            "/notifications",
            "POST",
            json(
                "device" to installation,
                "platform" to "fcm",
                "fid" to fid,
                "language" to if (Locale.getDefault().language == "ru") "ru" else "en",
                "messages" to true,
                "calls" to ringing,
            ),
        )
        return true
    }

    // MainActivity is exported for the launcher. Do not treat arbitrary extras
    // from another application as a request to enable audio.
    fun readTap(intent: Intent?): Pair<NotificationRoute, Boolean>? {
        if (
            !enabled ||
                intent == null ||
                intent.action !in setOf(ACTION_ANSWER, ACTION_OPEN, ACTION_DECLINE)
        )
            return null
        val nonce = prefs.getString("nonce", null) ?: return null
        if (intent.getStringExtra("nonce") != nonce) return null
        val data = routeFields.associateWith { intent.getStringExtra(it).orEmpty() }
        val route = NotificationRoute.parse(data, device, System.currentTimeMillis()) ?: return null
        if (route.kind == "ring") {
            if (!ringing) return null
            system.cancel(route.id, 1)
        }
        return route to (intent.action == ACTION_ANSWER)
    }

    private fun pending(fields: Map<String, String>, action: String): PendingIntent {
        val decline = action == ACTION_DECLINE
        val target = if (decline) DeclineCall::class.java else MainActivity::class.java
        val intent = Intent(app, target).setAction(action)
        intent.putExtra("nonce", prefs.getString("nonce", null))
        for (key in routeFields) intent.putExtra(key, fields[key].orEmpty())
        val key = listOf(fields["id"], fields["space"], fields["room"], action).hashCode()
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        if (decline) return PendingIntent.getBroadcast(app, key, intent, flags)
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(app, key, intent, flags)
    }

    fun activity(event: Obj) {
        val fields =
            mapOf(
                "device" to device,
                "kind" to event.text("kind"),
                "space" to event.text("space"),
                "room" to event.text("room"),
                "expires" to (System.currentTimeMillis() + 300000L).toString(),
            )
        post(fields, local = true)
    }

    fun receive(fields: Map<String, String>) = post(fields, local = false)

    private fun post(fields: Map<String, String>, local: Boolean) {
        if (!enabled) return
        val now = System.currentTimeMillis()
        val route = NotificationRoute.parse(fields, device, now) ?: return
        if (route.kind == "end") {
            system.cancel(route.id, 1)
            return
        }
        if ((!local && foreground) || !system.areNotificationsEnabled()) return
        if (
            Build.VERSION.SDK_INT >= 33 &&
                app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                    PackageManager.PERMISSION_GRANTED
        )
            return
        val call = route.kind == "ring"
        if (call && !ringing) return
        val channel = if (call) RINGS else ACTIVITY
        val title = if (call) localCopy("Incoming call") else localCopy("New activity in Corona")
        val settings =
            if (!call)
                NotificationChannel(
                    ACTIVITY,
                    localCopy("Notifications"),
                    NotificationManager.IMPORTANCE_DEFAULT,
                )
            else
                NotificationChannel(
                        RINGS,
                        localCopy("Incoming calls"),
                        NotificationManager.IMPORTANCE_HIGH,
                    )
                    .apply {
                        setSound(
                            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                .build(),
                        )
                    }
        system.createNotificationChannel(settings)
        val note =
            Notification.Builder(app, channel)
                .setSmallIcon(R.drawable.ic_notification)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentTitle(title)
                .setContentIntent(pending(fields, ACTION_OPEN))
                .setAutoCancel(true)
        if (call) {
            val answer = pending(fields, ACTION_ANSWER)
            val decline = pending(fields, ACTION_DECLINE)
            note
                .setCategory(Notification.CATEGORY_CALL)
                .setTimeoutAfter((route.expires - now).coerceIn(1L, 35000L))
                .setOnlyAlertOnce(true)
            if (Build.VERSION.SDK_INT >= 31) {
                val caller = Person.Builder().setName(title).setImportant(true).build()
                note.setStyle(Notification.CallStyle.forIncomingCall(caller, decline, answer))
            } else {
                note.addAction(
                    Notification.Action.Builder(null, localCopy("Decline"), decline).build()
                )
                note.addAction(
                    Notification.Action.Builder(null, localCopy("Answer"), answer).build()
                )
            }
            system.notify(route.id, 1, note.build())
        } else {
            system.notify(route.room.toString(), 2, note.build())
        }
    }

    fun dismiss(id: String) = system.cancel(id, 1)
}

class DeclineCall : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as Application
        val alerts = PhoneNotifications(app)
        val route = alerts.readTap(intent)?.first ?: return
        if (route.kind != "ring" || intent.action != ACTION_DECLINE) return
        val receiver = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                withTimeout(7000) {
                    val client = Credentials(app).read() ?: return@withTimeout
                    if (alerts.readTap(intent) == null) return@withTimeout
                    client.api(
                        route.path,
                        "POST",
                        json("action" to "decline", "invite" to route.id),
                    )
                }
            } catch (_: Exception) {
                // Invites also expire on the server if the network is unavailable.
            } finally {
                receiver.finish()
            }
        }
    }
}
