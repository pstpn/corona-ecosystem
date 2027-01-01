package org.pstpn.corona

import android.content.Intent
import android.os.Bundle
import android.view.HapticFeedbackConstants
import androidx.activity.*
import androidx.activity.compose.*
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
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
                val places = remember(hub.service) { WorkspacePlaces() }
                val active = hub.foreground
                LifecycleResumeEffect(hub) {
                    hub.foreground = true
                    PhoneNotifications.foreground = true
                    hub.begin()
                    onPauseOrDispose {
                        hub.foreground = false
                        PhoneNotifications.foreground = false
                        hub.stop()
                    }
                }
                NearbyCinemaHost {
                    if (LocalCinemaCover.current) {
                        DisposableEffect(hub) {
                            hub.cinemaVisible = true
                            onDispose { hub.cinemaVisible = false }
                        }
                    }
                    if (hub.service == null) SignIn(hub)
                    else if (!hub.online && !hub.spacesReady && hub.callTarget == null) {
                        Column(
                            Modifier.safeDrawingPadding()
                                .widthIn(max = 540.dp)
                                .verticalScroll(rememberScrollState())
                                .padding(CoronaStyle.inset),
                            verticalArrangement = Arrangement.spacedBy(CoronaStyle.inset),
                        ) {
                            Brand()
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
                            Primary(localCopy("Retry"), ready = !hub.retrying) { hub.reconnect() }
                            NearbyCinemaButton()
                            TextButton(onClick = { hub.panel("account") }) {
                                Text(localCopy("Account"))
                            }
                        }
                        if (hub.screen.isNotEmpty()) Sheet(hub)
                    } else if (!hub.spacesReady && hub.callTarget == null) {
                        Column(
                            Modifier.fillMaxSize().safeDrawingPadding(),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            CircularProgressIndicator(color = Pearl)
                            if (hub.navigation.pending != null)
                                TextButton(onClick = hub::cancelSwitch) {
                                    Text(localCopy("Cancel"))
                                }
                            NearbyCinemaButton()
                        }
                    } else {
                        Box(Modifier.fillMaxSize()) {
                            val route = hub.callTarget
                            val anchor = remember(route) { CallAnchor() }
                            val reduced = !active || !interactionMotion()
                            val folded by
                                key(route) {
                                    animateFloatAsState(
                                        targetValue = if (hub.minimized) 1f else 0f,
                                        animationSpec =
                                            if (reduced) snap()
                                            else tween(CallFoldMillis, easing = chatEase),
                                        label = "Call",
                                    )
                                }
                            // Keep the same chat and scroll position under a call. Skip its
                            // drawing while covered instead of rebuilding it on the first frame back.
                            val workspaceActive = route == null || hub.minimized
                            Box(
                                Modifier.interactiveWhen(workspaceActive).drawWithContent {
                                    if (workspaceActive || folded > 0f) drawContent()
                                }
                            ) {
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
                                    Workspace(hub, places, anchor)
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
                                        .pointerInput(route) {
                                            // During the fold the WebView can still cover the
                                            // return
                                            // button. Let a second tap immediately reverse
                                            // direction.
                                            awaitEachGesture {
                                                val down =
                                                    awaitFirstDown(pass = PointerEventPass.Initial)
                                                if (!hub.minimized) return@awaitEachGesture
                                                down.consume()
                                                if (anchor.bounds?.contains(down.position) != true)
                                                    return@awaitEachGesture
                                                val up =
                                                    waitForUpOrCancellation(
                                                        PointerEventPass.Initial
                                                    ) ?: return@awaitEachGesture
                                                if (anchor.bounds?.contains(up.position) == true) {
                                                    up.consume()
                                                    hub.minimized = false
                                                }
                                            }
                                        }
                                        .graphicsLayer {
                                            val progress = folded
                                            val target = anchor.bounds
                                            alpha = 1f - progress
                                            // Fold the existing WebView onto the measured header.
                                            // It stays mounted and a second tap retargets the layer.
                                            if (target != null && !target.isEmpty && !reduced && size.width > 0f && size.height > 0f) {
                                                transformOrigin = TransformOrigin(.5f, 0f)
                                                val scale = callFoldLimit(size.width, size.height, target)
                                                scaleX = foldScale(1f, scale, progress)
                                                scaleY = scaleX
                                                translationX = (target.center.x - size.width / 2) * progress
                                                translationY = target.top * progress
                                            }
                                        }
                                        .drawWithContent {
                                            val progress = folded
                                            val target = anchor.bounds
                                            if (progress <= 0f || reduced || target == null || target.isEmpty) {
                                                drawContent()
                                            } else if (progress < 1f) {
                                                val scale = callFoldLimit(size.width, size.height, target)
                                                val dx = (size.width - target.width / scale).coerceAtLeast(0f)
                                                val dy = (size.height - target.height / scale).coerceAtLeast(0f)
                                                val inset = dx * progress * .5f
                                                clipRect(inset, 0f, size.width - inset, size.height - dy * progress) {
                                                    this@drawWithContent.drawContent()
                                                }
                                            }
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

internal class CallAnchor {
    var bounds by mutableStateOf<Rect?>(null)
}

@Composable
internal fun ReturnToCall(anchor: CallAnchor, name: String? = null, restore: () -> Unit) {
    val view = LocalView.current
    val stacked = LocalDensity.current.fontScale > 1.3f
    val label = localCopy("Return to call")
    TextButton(
        onClick = {
            view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
            restore()
        },
        modifier =
            Modifier.then(if (name != null) Modifier.fillMaxWidth() else Modifier)
                .heightIn(min = CoronaStyle.minimumTarget)
                .onPlaced { anchor.bounds = it.boundsInRoot() },
        contentPadding = PaddingValues(horizontal = CoronaStyle.gap, vertical = 6.dp),
        colors =
            ButtonDefaults.textButtonColors(contentColor = Jade, containerColor = Jade.copy(.1f)),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(CoronaStyle.radius),
    ) {
        Icon(Icons.Outlined.Phone, null)
        Spacer(Modifier.width(CoronaStyle.compact))
        if (name == null) {
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
            return@TextButton
        }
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
