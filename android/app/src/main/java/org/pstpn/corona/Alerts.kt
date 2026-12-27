package org.pstpn.corona

import android.Manifest
import android.media.*
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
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
            Text(alerts.deliveryStatus, color = Quiet, style = MaterialTheme.typography.bodySmall)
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
        val player =
            if (audio.ringerMode == AudioManager.RINGER_MODE_NORMAL) {
                val sound = MediaPlayer()
                try {
                    sound.setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    )
                    context.assets.openFd("dialogue.wav").use { sound.setDataSource(it) }
                    sound.isLooping = true
                    sound.setOnPreparedListener { player ->
                        val fade =
                            android.media.VolumeShaper.Configuration.Builder()
                                .setDuration(90L)
                                .setCurve(floatArrayOf(0f, 1f), floatArrayOf(0f, 1f))
                                .build()
                        runCatching {
                            player.createVolumeShaper(fade).apply(android.media.VolumeShaper.Operation.PLAY)
                        }
                        player.start()
                    }
                    sound.prepareAsync()
                    sound
                } catch (_: Exception) {
                    sound.release()
                    null
                }
            } else null
        onDispose {
            player?.setOnPreparedListener(null)
            player?.release()
        }
    }
    var shown by remember(room.offerId) { mutableStateOf(false) }
    val slide by animateFloatAsState(if (shown) 1f else 0f, tween(180), label = "Incoming call")
    LaunchedEffect(room.offerId) { shown = true }
    Popup(alignment = Alignment.TopCenter) {
        Surface(
            modifier =
                Modifier.safeDrawingPadding()
                    .padding(horizontal = 10.dp, vertical = 8.dp)
                    .widthIn(max = 460.dp)
                    .fillMaxWidth()
                    .graphicsLayer {
                        alpha = slide
                        translationY = (slide - 1) * 18.dp.toPx()
                    },
            shape = RoundedCornerShape(26.dp),
            color = Color(0xFF1A1E29),
            shadowElevation = 12.dp,
        ) {
            Row(
                Modifier.padding(14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Face(offer.name, offer.optLong("from"), 42)
                Column(Modifier.weight(1f)) {
                    Text(
                        offer.name,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.titleMedium,
                        color = Snow,
                    )
                    Text(
                        room.text("label"),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodySmall,
                        color = Quiet,
                    )
                }
                FilledIconButton(
                    onClick = { inbox.decline(room) },
                    modifier = Modifier.size(48.dp),
                    colors =
                        IconButtonDefaults.filledIconButtonColors(
                            containerColor = Color(0xFFCC364C),
                            contentColor = Color.White,
                        ),
                ) {
                    Icon(Icons.Outlined.Phone, localCopy("Decline"), Modifier.rotate(135f))
                }
                FilledIconButton(
                    onClick = { inbox.accept(room, "audio") },
                    modifier = Modifier.size(48.dp),
                    colors =
                        IconButtonDefaults.filledIconButtonColors(
                            containerColor = Jade,
                            contentColor = Coal,
                        ),
                ) {
                    Icon(Icons.Outlined.Phone, localCopy("Answer"))
                }
            }
        }
    }
}

@Composable
internal fun MissedCallRow(hub: Hub, item: Obj) {
    val entry = hub.callEntry(item.callPath)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f)
                .clickable(enabled = entry != CallEntry.Unavailable) {
                    hub.callTarget = CallTarget(item.callPath, item.text("label"), hub.client)
                }
                .heightIn(min = 56.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Outlined.Phone,
                localCopy(if (entry == CallEntry.Restore) "Return to call" else "Call back"),
                tint = if (entry == CallEntry.Unavailable) Quiet else Rose,
            )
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
