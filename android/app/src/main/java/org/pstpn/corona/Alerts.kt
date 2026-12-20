package org.pstpn.corona

import android.Manifest
import android.media.*
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat

@Composable
internal fun NotificationSettings(hub: Hub) {
    val alerts = hub.alerts
    val request =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
            if (allowed) alerts.change(true, alerts.ringing)
            else alerts.status = localCopy("Allow notifications in Settings to continue.")
        }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(localCopy("Incoming calls"), Modifier.weight(1f))
        Switch(
            checked = alerts.ringing,
            onCheckedChange = { alerts.change(alerts.enabled, it) },
            modifier = Modifier.semantics { contentDescription = localCopy("Incoming calls") },
        )
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(localCopy("Notifications"))
            Text(alerts.status, color = Quiet, style = MaterialTheme.typography.bodySmall)
        }
        Switch(
            checked = alerts.enabled,
            onCheckedChange = {
                if (it && Build.VERSION.SDK_INT >= 33)
                    request.launch(Manifest.permission.POST_NOTIFICATIONS)
                else alerts.change(it, alerts.ringing)
            },
            modifier = Modifier.semantics { contentDescription = localCopy("Notifications") },
        )
    }
}

@Composable
internal fun IncomingCall(hub: Hub, room: Obj) {
    val offer = room.optJSONObject("incoming") ?: return
    val context = LocalContext.current
    val inbox = hub.alerts
    DisposableEffect(room.offerId) {
        val audio = context.getSystemService(AudioManager::class.java)
        val sound = runCatching {
            if (audio.ringerMode == AudioManager.RINGER_MODE_NORMAL)
                RingtoneManager.getRingtone(
                    context,
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                )
            else null
        }
            .getOrNull()
        runCatching { sound?.play() }
        onDispose { sound?.stop() }
    }
    AlertDialog(
        onDismissRequest = { inbox.decline(room) },
        icon = { Face(offer.name, offer.optLong("from"), 52) },
        title = { Text(offer.name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column {
                Text(localCopy("Incoming call") + " · " + room.text("label"), color = Quiet)
                if (offer.optBoolean("video"))
                    TextButton(onClick = { inbox.accept(room, "video") }) {
                        Icon(androidx.compose.ui.res.painterResource(R.drawable.ic_video), null)
                        Spacer(Modifier.width(6.dp))
                        Text(localCopy("Answer with video"))
                    }
            }
        },
        confirmButton = {
            Button(
                onClick = { inbox.accept(room, "audio") },
                colors = ButtonDefaults.buttonColors(containerColor = Jade, contentColor = Coal),
            ) {
                Text(localCopy("Answer"))
            }
        },
        dismissButton = {
            TextButton(onClick = { inbox.decline(room) }) {
                Text(localCopy("Decline"), color = Rose)
            }
        },
    )
}

@Composable
internal fun MissedCallRow(hub: Hub, item: Obj) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f)
                .clickable {
                    hub.callTarget = CallTarget(item.callPath, item.text("label"), hub.client)
                }
                .heightIn(min = 56.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Outlined.Phone, localCopy("Call back"), tint = Rose)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(item.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(item.text("label"), color = Quiet, style = MaterialTheme.typography.bodySmall)
            }
            Text(
                DateFormat.getTimeInstance(DateFormat.SHORT)
                    .format(java.util.Date(item.optLong("at"))),
                color = Quiet,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        IconButton(onClick = { hub.alerts.dismiss(item) }) {
            Icon(Icons.Outlined.Close, localCopy("Dismiss call"))
        }
    }
}
