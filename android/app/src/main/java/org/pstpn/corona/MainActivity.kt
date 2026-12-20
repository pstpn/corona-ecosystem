package org.pstpn.corona

import android.content.Intent
import android.os.Bundle
import androidx.activity.*
import androidx.activity.compose.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.LifecycleResumeEffect

class MainActivity : ComponentActivity() {
    private val session by viewModels<Hub>()

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        session.alerts.tap(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) session.alerts.tap(intent)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(0),
            navigationBarStyle = SystemBarStyle.dark(0),
        )
        setContent {
            MaterialTheme(colorScheme = scheme) {
                val hub = session
                var active by remember { mutableStateOf(false) }
                LifecycleResumeEffect(hub) {
                    active = true
                    PhoneNotifications.foreground = true
                    hub.begin()
                    onPauseOrDispose {
                        active = false
                        PhoneNotifications.foreground = false
                        hub.stop()
                    }
                }
                Surface(Modifier.fillMaxSize(), color = Coal) {
                    if (hub.service == null) SignIn(hub)
                    else if (!hub.online && hub.space.id == 0L) {
                        Column(
                            Modifier.safeDrawingPadding()
                                .verticalScroll(rememberScrollState())
                                .padding(26.dp),
                            verticalArrangement = Arrangement.spacedBy(18.dp),
                        ) {
                            Brand()
                            Spacer(Modifier.height(64.dp))
                            Icon(Icons.Outlined.Refresh, null, Modifier.size(42.dp), tint = Pearl)
                            Text(
                                localCopy("Waiting for your server"),
                                style = MaterialTheme.typography.headlineLarge,
                            )
                            Text(hub.client.endpoint, style = MaterialTheme.typography.titleMedium)
                            Text(
                                localCopy(
                                    "Check that the host is running and reachable. For Nearby, connect to the same network. Corona will retry automatically."
                                ),
                                color = Quiet,
                            )
                            TextButton(onClick = hub::logout) { Text(localCopy("Sign out")) }
                        }
                    } else if (hub.callTarget != null) CallSurface(hub, hub.callTarget!!)
                    else {
                        val tone = hub.tab.accent
                        MaterialTheme(
                            colorScheme =
                                scheme.copy(
                                    primary = tone,
                                    secondary = tone,
                                    secondaryContainer = tone.copy(alpha = .16f),
                                    onSecondaryContainer = tone,
                                )
                        ) {
                            Workspace(hub)
                        }
                    }
                }
                if (active && hub.callTarget == null) {
                    hub.alerts.incoming?.let { IncomingCall(hub, it) }
                }
                if (hub.problem.isNotEmpty()) {
                    AlertDialog(
                        onDismissRequest = { hub.problem = "" },
                        title = { Text("Corona") },
                        text = { Text(hub.problem) },
                        confirmButton = {
                            TextButton(onClick = { hub.problem = "" }) { Text("OK") }
                        },
                    )
                }
            }
        }
    }
}
