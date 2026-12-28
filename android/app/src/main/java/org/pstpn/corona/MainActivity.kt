package org.pstpn.corona

import android.animation.ValueAnimator
import android.content.Intent
import android.os.Bundle
import android.view.HapticFeedbackConstants
import androidx.activity.*
import androidx.activity.compose.*
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextOverflow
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
                    else if (!hub.online && hub.space.id == 0L && hub.callTarget == null) {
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
                            NearbyCinemaButton()
                            TextButton(onClick = hub::logout) { Text(localCopy("Sign out")) }
                        }
                    } else if (!hub.spacesReady && hub.callTarget == null) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(color = Pearl)
                        }
                    } else {
                        Box(Modifier.fillMaxSize()) {
                            val route = hub.callTarget
                            val reduced = remember(active) { !ValueAnimator.areAnimatorsEnabled() }
                            val folded by
                                key(route) {
                                    animateFloatAsState(
                                        targetValue = if (hub.minimized) 1f else 0f,
                                        animationSpec =
                                            if (reduced) snap()
                                            else
                                                tween(
                                                    390,
                                                    easing = CubicBezierEasing(.16f, .88f, .25f, 1f),
                                                ),
                                        label = "Call",
                                    )
                                }
                            // Keep the workspace under the call until the fade finishes.
                            val revealing by remember(route) { derivedStateOf { folded > 0f } }
                            if (route == null || hub.minimized || revealing) {
                                val inset =
                                    if (route == null) Modifier else Modifier.statusBarsPadding()
                                Column(
                                    if (route != null && !hub.minimized)
                                        inset.clearAndSetSemantics {}
                                    else inset
                                ) {
                                    if (route != null)
                                        ReturnToCall(route.name) { hub.minimized = false }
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
                            if (route != null) {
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

@Composable
private fun ReturnToCall(name: String, restore: () -> Unit) {
    val view = LocalView.current
    val stacked = LocalDensity.current.fontScale > 1.3f
    val label = localCopy("Return to call")
    TextButton(
        onClick = {
            view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
            restore()
        },
        modifier =
            Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                .fillMaxWidth()
                .heightIn(min = 48.dp),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
        colors = ButtonDefaults.textButtonColors(contentColor = Jade),
    ) {
        Icon(Icons.Outlined.Phone, null)
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f).padding(end = 10.dp)) {
            Text(
                name,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (stacked) Text(label)
        }
        if (!stacked) Text(label)
    }
}
