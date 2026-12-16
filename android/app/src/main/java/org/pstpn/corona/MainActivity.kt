package org.pstpn.corona

import android.os.Bundle
import androidx.activity.*
import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.List
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.core.net.toUri
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlin.math.*

val Coal = Color(0xFF09090E)
val Pearl = Color(0xFFE5E9F4)
val Snow = Color(0xFFF8F8FC)
val Quiet = Color(0xFFBBC1CE)
val Panel = Color(0xFF191B22)
val Line = Color(0xFF343845)
val tones =
    listOf(
        Pearl,
        Color(0xFF9FE8C7),
        Color(0xFF9ED3FF),
        Color(0xFFB5B9FF),
        Color(0xFFFFA59C),
        Color(0xFFFFDD82),
    )
val scheme =
    darkColorScheme(
        primary = Pearl,
        onPrimary = Coal,
        primaryContainer = Color(0xFF343E50),
        onPrimaryContainer = Pearl,
        secondary = Pearl,
        secondaryContainer = Color(0xFF323B49),
        onSecondaryContainer = Pearl,
        surface = Coal,
        onSurface = Snow,
        surfaceContainer = Panel,
        background = Coal,
        onBackground = Snow,
        onSurfaceVariant = Quiet,
        outline = Color(0xFF747C91),
        outlineVariant = Line,
    )

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(0),
            navigationBarStyle = SystemBarStyle.dark(0),
        )
        setContent {
            MaterialTheme(colorScheme = scheme) {
                val hub: Hub = viewModel()
                LifecycleResumeEffect(hub) {
                    hub.begin()
                    onPauseOrDispose { hub.stop() }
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
                                localCopy("Check that the host is running and reachable. For Nearby, connect to the same network. Corona will retry automatically."),
                                color = Quiet,
                            )
                            TextButton(onClick = hub::logout) { Text(localCopy("Sign out")) }
                        }
                    } else if (hub.callTarget != null) CallSurface(hub, hub.callTarget!!)
                    else {
                        val tone = productTones[hub.tab]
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
fun Brand() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Icon(
            painter = androidx.compose.ui.res.painterResource(R.drawable.rays),
            contentDescription = null,
            modifier = Modifier.size(31.dp).scale(1.65f),
            tint = Color.Unspecified,
        )
        Text("Corona", fontSize = 24.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-.8).sp)
    }
}

@Composable
fun Face(value: String, id: Long, size: Int = 36) {
    val tint = tones[(id % 6).toInt()]
    Box(
        Modifier.size(size.dp).background(tint.copy(.18f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            value.trim().split(" ").take(2).map { it.take(1) }.joinToString("").uppercase(),
            color = tint,
            maxLines = 1,
            fontSize = (size * .34).sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
fun Field(
    label: String,
    value: String,
    change: (String) -> Unit,
    secret: Boolean = false,
    lines: Int = 1,
) {
    OutlinedTextField(
        value,
        change,
        Modifier.fillMaxWidth(),
        label = { Text(label) },
        singleLine = lines == 1,
        maxLines = lines,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = if (secret) KeyboardType.Password else KeyboardType.Text,
                autoCorrectEnabled = false,
            ),
        shape = RoundedCornerShape(15.dp),
        visualTransformation =
            if (secret) PasswordVisualTransformation() else VisualTransformation.None,
    )
}

@Composable
fun Primary(label: String, ready: Boolean = true, tap: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = animateFloatAsState(
        if (pressed) .976f else 1f,
        spring(dampingRatio = .84f, stiffness = 710f),
        label = "Press",
    )
    Button(
        interactionSource = interaction,
        onClick = tap,
        enabled = ready,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).graphicsLayer {
            scaleX = scale.value
            scaleY = scale.value
        },
    ) {
        Text(label, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.width(10.dp))
        Icon(Icons.AutoMirrored.Outlined.ArrowForward, null)
    }
}

@Composable
private fun SignIn(h: Hub) {
    var address by rememberSaveable { mutableStateOf("") }
    var status by remember { mutableStateOf<Obj?>(null) }
    var invite by remember { mutableStateOf("") }
    var join by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var handle by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var group by remember { mutableStateOf("") }
    var setup by remember { mutableStateOf("") }
    var waiting by remember { mutableStateOf(false) }
    val scan =
        rememberLauncherForActivityResult(ScanContract()) { result ->
            val value = result.contents.orEmpty()
            if (value.startsWith("corona://") || value.startsWith("https://")) address = value
            else if (value.isNotEmpty()) h.problem = localCopy("This is not a Corona connection code.")
        }
    fun connectNow() {
        waiting = true
        h.run {
            try {
                val (origin, code) = Service.address(address)
                val info = Service(origin).api("/status")
                check(info.name == "Corona") { localCopy("Check the server address.") }
                invite = code
                join = code.isNotEmpty()
                status = info
                address = origin
                if (
                    BuildConfig.DEBUG &&
                        info.optBoolean("demo") &&
                        origin == "http://127.0.0.1:7480" &&
                        info.text("localTest").isNotEmpty()
                ) {
                    address = Service.address(info.text("localTest")).first
                }
            } finally {
                waiting = false
            }
        }
    }
    val context = LocalContext.current
    val requestNearby =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) connectNow()
            else h.problem = localCopy("Local network access is required for Nearby.")
        }
    fun connect() {
        val perm = "android.permission.ACCESS_LOCAL_NETWORK"
        val host =
            (if (address.contains("://")) address else "https://" + address).toUri().host.orEmpty()
        if (
            android.os.Build.VERSION.SDK_INT >= 37 &&
                !host.startsWith("127.") &&
                (address.startsWith("corona://") ||
                    Service.local(host) ||
                    host.endsWith(".local")) &&
                context.checkSelfPermission(perm) !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
        )
            requestNearby.launch(perm)
        else connectNow()
    }
    fun back() {
        status = null
        invite = ""
        password = ""
    }
    BackHandler(enabled = status != null) { back() }
    Box(
        Modifier.fillMaxSize().safeDrawingPadding().imePadding(),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier.widthIn(max = 540.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Brand()
            val info = status
            if (info == null) {
                Glow(195)
                Text(
                    localCopy("Your people,\nin one place."),
                    fontSize = 42.sp,
                    lineHeight = 44.sp,
                    letterSpacing = (-1.5).sp,
                    fontWeight = FontWeight.Medium,
                )
                Text(
                    localCopy("Paste a link or enter a server address."),
                    color = Quiet,
                )
                Field(localCopy("Server or invitation"), address, { address = it })
                Primary(localCopy("Continue"), !waiting && address.isNotBlank()) { connect() }
                OutlinedButton(
                    onClick = {
                        scan.launch(
                            ScanOptions()
                                .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                                .setBeepEnabled(false)
                                .setOrientationLocked(false)
                                .setPrompt(localCopy("Scan a trusted Corona code"))
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(localCopy("Scan a code"))
                }
                if (
                    BuildConfig.DEBUG &&
                        (android.os.Build.FINGERPRINT.contains("generic") ||
                            android.os.Build.MODEL.contains("sdk", true))
                ) {
                    TextButton(
                        onClick = {
                            address = "http://127.0.0.1:7480"
                            connect()
                        },
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                    ) {
                        Text(localCopy("Local test server"))
                    }
                }
            } else {
                TextButton(onClick = { back() }) {
                    Text(
                        if (address.startsWith("corona://"))
                            localCopy("Nearby ·") + " " + address.removePrefix("corona://").substringBefore("/")
                        else address,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                val first = info.optBoolean("needsSetup")
                val demo = info.optBoolean("demo")
                val create = join || first
                Text(
                    when {
                        demo -> localCopy("Explore Corona")
                        first -> localCopy("Start a space")
                        join -> localCopy("Join a group")
                        else -> localCopy("Welcome back")
                    },
                    style = MaterialTheme.typography.headlineLarge,
                )
                if (demo) {
                    Glow()
                    Text(localCopy("This sample group resets when the demo server stops."), color = Quiet)
                } else {
                    if (create) {
                        if (first) {
                            if (info.optBoolean("setupCodeRequired"))
                                Field(localCopy("Server setup code"), setup, { setup = it })
                            Field(localCopy("Space name"), group, { group = it })
                        } else Field(localCopy("Invitation code"), invite, { invite = it })
                        Field(localCopy("Your name"), name, { name = it })
                    }
                    Field(localCopy("Handle"), handle, { handle = it })
                    Field(
                        if (create) localCopy("Passphrase, 10+ characters") else localCopy("Passphrase"),
                        password,
                        { password = it },
                        true,
                    )
                }
                Primary(
                    if (demo) localCopy("Open demo") else if (create) localCopy("Create account") else localCopy("Sign in"),
                    !waiting,
                ) {
                    waiting = true
                    h.run {
                        try {
                            h.signin(
                                address,
                                if (demo) "demo" else if (create) "register" else "login",
                                json(
                                    "name" to name,
                                    "handle" to handle,
                                    "password" to password,
                                    "invite" to invite,
                                    "space" to group,
                                    "setup" to setup,
                                ),
                            )
                            if (!demo && !create && invite.isNotEmpty()) {
                                val joined = h.client.api("/join", "POST", json("invite" to invite))
                                h.reload(joined.id)
                            }
                        } finally {
                            waiting = false
                        }
                    }
                }
                if (!demo && !first)
                    TextButton(onClick = { join = !join }) {
                        Text(if (join) localCopy("I already have an account") else localCopy("Use an invitation"))
                    }
            }
            if (waiting) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
    }
}

val labels = listOf(localCopy("Spaces"), localCopy("Chat"), localCopy("Drive"), localCopy("Events"), localCopy("Calls"))

@Composable
fun AppSymbol(index: Int) {
    val tint = productTones[index]
    if (index == 4) {
        Icon(Icons.Outlined.Phone, null, tint = tint)
        return
    }
    Canvas(Modifier.size(24.dp)) {
        val ratio = size.width / 24
        val stroke = Stroke(width = 1.8f * ratio, cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun p(x: Int, y: Int) = Offset(x * ratio, y * ratio)
        fun ln(x: Int, y: Int, u: Int, v: Int) =
            drawLine(tint, p(x, y), p(u, v), 1.8f * ratio, StrokeCap.Round)
        fun box(x: Int, y: Int, w: Int, h: Int) =
            drawRoundRect(
                tint,
                p(x, y),
                Size(w * ratio, h * ratio),
                CornerRadius(3 * ratio),
                style = stroke,
            )
        when (index) {
            0 ->
                for (x in listOf(9, 15)) rotate(32f, p(x, 12)) {
                    drawOval(tint, p(x - 6, 3), Size(12 * ratio, 18 * ratio), style = stroke)
                }
            1 -> {
                box(3, 4, 18, 15)
                ln(6, 19, 5, 22)
                ln(5, 22, 10, 19)
                ln(8, 10, 16, 10)
                ln(8, 14, 13, 14)
            }
            2 -> {
                box(2, 7, 20, 13)
                ln(3, 11, 21, 11)
                ln(3, 8, 4, 4)
                ln(4, 4, 10, 4)
                ln(10, 4, 13, 7)
            }
            else -> {
                box(3, 5, 18, 16)
                ln(4, 10, 20, 10)
                ln(8, 3, 8, 7)
                ln(16, 3, 16, 7)
                ln(9, 15, 12, 15)
            }
        }
    }
}

val LocalUpload = staticCompositionLocalOf<() -> Unit> { {} }
val LocalSave = staticCompositionLocalOf<(String, String) -> Unit> { { _, _ -> } }

@Composable
fun Workspace(h: Hub) {
    var target by rememberSaveable { mutableStateOf("") }
    val open =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
            it?.let(h::upload)
        }
    val save =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("application/octet-stream")
        ) {
            if (it != null && target.isNotEmpty()) h.download(it, target)
        }
    BackHandler(enabled = h.tab != 0 && h.screen.isEmpty()) { h.openTab(0) }
    CompositionLocalProvider(
        LocalUpload provides { open.launch(arrayOf("*/*")) },
        LocalSave provides
            { path: String, name: String ->
                target = path
                save.launch(name)
            },
    ) {
        BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            val wide = maxWidth >= 720.dp
            val keyboard =
                WindowInsets.ime.getBottom(androidx.compose.ui.platform.LocalDensity.current) > 0
            Row {
                if (wide)
                    NavigationRail(containerColor = Coal) {
                        labels.forEachIndexed { i, title ->
                            NavigationRailItem(
                                selected = i == h.tab,
                                onClick = { h.openTab(i) },
                                icon = {
                                    if (i == 4 && h.calls.isNotEmpty()) {
                                        BadgedBox(
                                            badge = { Badge { Text(h.calls.size.toString()) } }
                                        ) {
                                            AppSymbol(i)
                                        }
                                    } else AppSymbol(i)
                                },
                                label = { Text(title) },
                            )
                        }
                    }
                Column(Modifier.weight(1f)) {
                    if (!h.online)
                        TextButton(onClick = { h.logout() }) { Text(localCopy("Reconnecting…  Sign out")) }
                    if (h.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 20.dp).heightIn(min = 64.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (h.tab == 0) Brand()
                        else if (h.tab == 1) {
                            TextButton(
                                onClick = { h.panel("rooms") },
                                modifier = Modifier.weight(1f, fill = false),
                            ) {
                                Text(
                                    if (h.direct) h.space.name else "# " + (h.room?.name ?: localCopy("Chat")),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    fontSize = 18.sp,
                                )
                                Icon(Icons.Outlined.ArrowDropDown, null)
                            }
                        } else
                            Text(labels[h.tab], fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.weight(1f))
                        if (h.space.id != 0L && (h.tab == 0 || (h.tab == 1 && wide)))
                            IconButton(onClick = { h.searching = true }) {
                                Icon(Icons.Outlined.Search, localCopy("Search this space"))
                            }
                        if (h.tab == 0) {
                            IconButton(onClick = { h.panel("spaces") }) {
                                Icon(Icons.AutoMirrored.Outlined.List, localCopy("Switch space"))
                            }
                            IconButton(onClick = { h.panel("account") }) {
                                Box(Modifier.semantics { contentDescription = localCopy("Account") }) {
                                    Face(h.me.name, h.me.id)
                                }
                            }
                        } else if (h.space.id != 0L) {
                            if (h.tab == 1)
                                IconButton(onClick = { h.room?.let(h::call) }) {
                                    Icon(Icons.Outlined.Phone, localCopy("Call channel"), tint = Sky)
                                }
                            if (h.tab == 1 || h.tab == 3)
                                IconButton(onClick = { h.panel("plan") }) {
                                    Icon(Icons.Outlined.DateRange, localCopy("Plan event"))
                                }
                            if (h.tab == 2) {
                                val upload = LocalUpload.current
                                FilledTonalButton(onClick = upload) { Text(localCopy("Upload")) }
                            }
                        }
                    }
                    Box(
                        Modifier.weight(1f).fillMaxWidth(),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Box(Modifier.widthIn(max = 780.dp).fillMaxSize()) {
                            if (h.space.id == 0L) Empty(h)
                            else AnimatedContent(
                                targetState = h.tab,
                                transitionSpec = {
                                    val sign = if (targetState > initialState) 1 else -1
                                    (fadeIn(tween(130)) + slideInHorizontally(tween(165)) {
                                        sign * it / 40
                                    }) togetherWith fadeOut(tween(85))
                                },
                                label = "Product",
                            ) { selected ->
                                when (selected) {
                                    0 -> Spaces(h)
                                    1 -> Chat(h)
                                    2 -> Drive(h)
                                    3 -> Events(h)
                                    else -> Calls(h)
                                }
                            }
                        }
                    }
                    if (!wide && !keyboard)
                        NavigationBar(
                            containerColor = Color(0xFF16151B),
                            windowInsets = WindowInsets(0, 0, 0, 0),
                        ) {
                            labels.forEachIndexed { i, title ->
                                NavigationBarItem(
                                    selected = i == h.tab,
                                    onClick = { h.openTab(i) },
                                    icon = {
                                        if (i == 4 && h.calls.isNotEmpty()) {
                                            BadgedBox(
                                                badge = { Badge { Text(h.calls.size.toString()) } }
                                            ) {
                                                AppSymbol(i)
                                            }
                                        } else AppSymbol(i)
                                    },
                                    label = { Text(title) },
                                )
                            }
                        }
                }
            }
            if (h.searching) SearchSpace(h) else if (h.screen.isNotEmpty()) Sheet(h)
        }
    }
}
