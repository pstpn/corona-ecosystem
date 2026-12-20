package org.pstpn.corona

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import androidx.core.content.ContextCompat
import java.util.UUID
import org.json.JSONArray

private const val ACTIVE_CHANNEL = "ongoing-calls"
private const val CALL_NOTICE = 42

// Only an accepted, live call can launch this service. It has no credentials,
// cannot start a call, and cannot restore a previous call after process death.
class ActiveCallService : android.app.Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.getStringExtra("endAction")
        if (action == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        val channel =
            NotificationChannel(
                ACTIVE_CHANNEL,
                localCopy("Ongoing call"),
                NotificationManager.IMPORTANCE_LOW,
            )
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val immutable = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open =
            PendingIntent.getActivity(
                this,
                0,
                Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                immutable,
            )
        val end =
            PendingIntent.getBroadcast(this, 0, Intent(action).setPackage(packageName), immutable)
        val notification =
            Notification.Builder(this, ACTIVE_CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(localCopy("Ongoing call"))
                .setContentIntent(open)
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(true)
                .setOngoing(true)
                .setUsesChronometer(true)
                .setWhen(intent.getLongExtra("since", System.currentTimeMillis()))
                .addAction(Notification.Action.Builder(null, localCopy("End call"), end).build())
                .build()
        if (Build.VERSION.SDK_INT >= 29) {
            var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            if (
                Build.VERSION.SDK_INT >= 30 &&
                    intent.getBooleanExtra("microphone", false) &&
                    checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                        PackageManager.PERMISSION_GRANTED
            ) {
                types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            try {
                startForeground(CALL_NOTICE, notification, types)
            } catch (_: SecurityException) {
                // A user can revoke capture permission while the service starts.
                stopSelf(startId)
            }
        } else startForeground(CALL_NOTICE, notification)
        return START_NOT_STICKY
    }
}

// All callbacks run on the main thread. A notification from an earlier call
// must never hang up a different one, even if Android delayed the tap.
internal class CallAudio(private val app: Application, onEnd: () -> Unit) {
    private val audio = app.getSystemService(AudioManager::class.java)
    private val endAction = app.packageName + ".END." + UUID.randomUUID()
    private val endReceiver =
        object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action == endAction) onEnd()
            }
        }
    private var since = 0L
    private var foregroundMic: Boolean? = null
    private var selected = ""
    private var wantsMic = false
    private val service = Intent(app, ActiveCallService::class.java)

    fun update(microphone: Boolean) {
        if (since == 0L) {
            since = System.currentTimeMillis()
            ContextCompat.registerReceiver(
                app,
                endReceiver,
                IntentFilter(endAction),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            audio.mode = AudioManager.MODE_IN_COMMUNICATION
        }
        wantsMic = microphone
        resume()
    }

    fun resume() {
        if (since == 0L || !PhoneNotifications.foreground || foregroundMic == wantsMic) return
        val request =
            Intent(service)
                .putExtra("endAction", endAction)
                .putExtra("since", since)
                .putExtra("microphone", wantsMic)
        // Android may already have backgrounded the activity between join and
        // response. Retry on resume, without requesting permissions here.
        try {
            app.startForegroundService(request)
            foregroundMic = wantsMic
        } catch (_: IllegalStateException) {
            foregroundMic = null
        } catch (_: SecurityException) {
            foregroundMic = null
        }
    }

    @Suppress("DEPRECATION")
    fun devices(selection: String?): Obj {
        if (since == 0L) return Obj()
        val entries = JSONArray()
        fun add(id: String, name: String) {
            entries.put(json("deviceId" to id, "label" to name))
        }
        add("", localCopy("System default"))
        if (Build.VERSION.SDK_INT >= 31) {
            val available = audio.availableCommunicationDevices
            if (selection != null) {
                if (selection.isEmpty()) audio.clearCommunicationDevice()
                else {
                    val choice = available.firstOrNull { it.id.toString() == selection }
                    if (choice == null || !audio.setCommunicationDevice(choice))
                        error(localCopy("Device unavailable. Choose another way to join."))
                }
                selected = selection
            }
            if (available.none { it.id.toString() == selected }) selected = ""
            for (device in available) {
                val label =
                    when (device.type) {
                        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> localCopy("Speaker")
                        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> localCopy("Earpiece")
                        else -> device.productName.toString().ifBlank { localCopy("Headset") }
                    }
                add(device.id.toString(), label)
            }
        } else {
            add("speaker", localCopy("Speaker"))
            if (selection != null) {
                audio.isSpeakerphoneOn = selection == "speaker"
                selected = selection
            }
        }
        return json("devices" to entries, "selected" to selected)
    }

    @Suppress("DEPRECATION")
    fun close() {
        if (since == 0L) return
        since = 0L
        app.unregisterReceiver(endReceiver)
        app.stopService(service)
        if (selected.isNotEmpty()) {
            if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice()
            else audio.isSpeakerphoneOn = false
        }
        audio.mode = AudioManager.MODE_NORMAL
        selected = ""
        foregroundMic = null
    }
}
