package org.pstpn.corona

import android.content.Intent
import android.os.Bundle
import androidx.activity.*
import androidx.activity.compose.*
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.clearAndSetSemantics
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
                    } else if (!hub.spacesReady && hub.callTarget == null) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(color = Pearl)
                        }
                    } else {
                        Box(Modifier.fillMaxSize()) {
                            if (hub.callTarget == null || hub.minimized) {
                                Column {
                                    if (hub.minimized)
                                        TextButton(
                                            onClick = { hub.minimized = false },
                                            modifier =
                                                Modifier.fillMaxWidth()
                                                    .statusBarsPadding()
                                                    .heightIn(min = 48.dp),
                                        ) {
                                            Icon(Icons.Outlined.Phone, null, tint = Jade)
                                            Spacer(Modifier.width(10.dp))
                                            Text(localCopy("Return to call"), color = Jade)
                                        }
                                    Box(Modifier.weight(1f)) {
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
                            }
                            hub.callTarget?.let { route ->
                                val folded by
                                    animateFloatAsState(
                                        targetValue = if (hub.minimized) 1f else 0f,
                                        animationSpec =
                                            tween(
                                                390,
                                                easing = CubicBezierEasing(.16f, .88f, .25f, 1f),
                                            ),
                                        label = "Call",
                                    )
                                Box(
                                    Modifier.fillMaxSize()
                                        .then(
                                            if (hub.minimized) Modifier.clearAndSetSemantics {}
                                            else Modifier
                                        )
                                        .layout { measurable, constraints ->
                                            val content = measurable.measure(constraints)
                                            layout(content.width, content.height) {
                                                content.place(
                                                    if (hub.minimized && folded >= 1f) content.width
                                                    else 0,
                                                    0,
                                                )
                                            }
                                        }
                                        .graphicsLayer {
                                            alpha = 1f - folded
                                            scaleX = 1f - .07f * folded
                                            scaleY = scaleX
                                            translationY = -42.dp.toPx() * folded
                                        }
                                ) {
                                    CallSurface(hub, route)
                                }
                            }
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
