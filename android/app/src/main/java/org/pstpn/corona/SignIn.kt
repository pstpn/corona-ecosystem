package org.pstpn.corona

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.core.net.toUri
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class CheckedServer(
    val address: String,
    val status: Obj,
    val preview: InvitationPreview?,
    val usedInvitation: Boolean,
)

private suspend fun inspectServer(input: String): CheckedServer =
    withContext(Dispatchers.IO) {
        val (origin, code) = Service.address(input)
        val server = Service(origin)
        val info = server.query("/status")
        check(info.name == "Corona") { localCopy("Check the server address.") }
        val canJoin = !info.optBoolean("demo") && !info.optBoolean("needsSetup")
        val preview = if (canJoin) server.previewInvitation(code) else null
        val local =
            BuildConfig.DEBUG &&
                info.optBoolean("demo") &&
                origin == "http://127.0.0.1:7480" &&
                info.text("localTest").isNotEmpty()
        CheckedServer(
            if (local) Service.address(info.text("localTest")).first else origin,
            info,
            preview,
            canJoin && code.isNotEmpty() && preview == null,
        )
    }

@Composable
fun SignIn(hub: Hub) {
    var address by rememberSaveable { mutableStateOf("") }
    var status by remember { mutableStateOf<Obj?>(null) }
    var invite by remember { mutableStateOf("") }
    var preview by remember { mutableStateOf<InvitationPreview?>(null) }
    var usedInvitation by remember { mutableStateOf(false) }
    var join by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var handle by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var group by remember { mutableStateOf("") }
    var setup by remember { mutableStateOf("") }
    var waiting by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val probe = remember { ServerCheck() }
    var permissionAddress by remember { mutableStateOf<String?>(null) }
    fun changeAddress(next: String) {
        permissionAddress = null
        probe.cancel()
        address = next
    }
    val scan =
        rememberLauncherForActivityResult(ScanContract()) { result ->
            val value = result.contents.orEmpty()
            if (value.startsWith("corona://") || value.startsWith("https://")) changeAddress(value)
            else if (value.isNotEmpty())
                hub.problem = localCopy("This is not a Corona connection code.")
        }
    fun connectNow() {
        if (waiting) return
        val input = address
        probe.start(scope, { inspectServer(input) }) { checked ->
            if (address != input) return@start
            preview = checked.preview
            usedInvitation = checked.usedInvitation
            invite = checked.preview?.code.orEmpty()
            join = checked.preview != null
            status = checked.status
            address = checked.address
        }
    }
    val context = LocalContext.current
    val requestNearby =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val requested = permissionAddress
            permissionAddress = null
            if (requested == address) {
                if (granted) connectNow()
                else probe.cancel(localCopy("Local network access is required for Nearby."))
            }
        }
    fun connect() {
        if (waiting || probe.running || permissionAddress != null) return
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
        ) {
            permissionAddress = address
            requestNearby.launch(perm)
        } else connectNow()
    }
    fun back() {
        status = null
        invite = ""
        preview = null
        usedInvitation = false
        password = ""
        setup = ""
    }
    fun cancelCheck() {
        probe.cancel(localCopy("Connection cancelled."))
    }
    BackHandler(enabled = !waiting && (status != null || probe.running)) {
        if (probe.running) cancelCheck() else back()
    }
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
                val height = LocalWindowInfo.current.containerSize.height
                val density = LocalDensity.current
                val large = density.fontScale > 1.3f
                val room = with(density) { height.toDp() }
                if (room >= 520.dp) {
                    if (room >= 620.dp || !large) Glow(if (large || room < 760.dp) 116 else 195)
                    Text(
                        localCopy("Your people,\nin one place"),
                        style =
                            if (large) MaterialTheme.typography.headlineLarge
                            else
                                MaterialTheme.typography.displaySmall.copy(
                                    fontSize = 42.sp,
                                    lineHeight = 44.sp,
                                    letterSpacing = (-1.5).sp,
                                ),
                        fontWeight = FontWeight.Medium,
                    )
                }
                Text(
                    localCopy("Paste a link or enter a server address."),
                    color = Quiet,
                )
                Field(localCopy("Server or invitation"), address, ::changeAddress)
                if (probe.running) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 52.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
                    ) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        Text(
                            localCopy("Connecting…"),
                            Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        TextButton(onClick = ::cancelCheck) { Text(localCopy("Cancel")) }
                    }
                } else {
                    if (probe.problem.isNotEmpty())
                        Text(
                            probe.problem,
                            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                            color = Quiet,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    Primary(
                        if (probe.problem.isEmpty()) localCopy("Continue") else localCopy("Retry"),
                        !waiting && address.isNotBlank() && permissionAddress == null,
                    ) {
                        connect()
                    }
                }
                OutlinedButton(
                    onClick = {
                        probe.cancel()
                        permissionAddress = null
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
                NearbyCinemaButton()
                if (
                    BuildConfig.DEBUG &&
                        (android.os.Build.FINGERPRINT.contains("generic") ||
                            android.os.Build.MODEL.contains("sdk", true))
                ) {
                    TextButton(
                        onClick = {
                            changeAddress("http://127.0.0.1:7480")
                            connect()
                        },
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                    ) {
                        Text(localCopy("Local test server"))
                    }
                }
            } else {
                TextButton(onClick = { back() }, enabled = !waiting) {
                    Text(
                        if (address.startsWith("corona://"))
                            localCopy("Nearby ·") +
                                " " +
                                address.removePrefix("corona://").substringBefore("/")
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
                    Text(
                        localCopy("This sample group resets when the demo server stops."),
                        color = Quiet,
                    )
                } else {
                    if (usedInvitation && !create) {
                        Text(
                            localCopy(
                                "Already joined? Sign in with your existing account. Otherwise, ask for a new invitation."
                            ),
                            color = Quiet,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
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
                        if (create) localCopy("Passphrase, 10+ characters")
                        else localCopy("Passphrase"),
                        password,
                        { password = it },
                        true,
                    )
                }
                val action =
                    when {
                        demo -> localCopy("Open demo")
                        create -> localCopy("Create account")
                        else -> localCopy("Sign in")
                    }
                val ready =
                    demo ||
                        (handle.isNotBlank() &&
                            password.isNotEmpty() &&
                            (!create || (name.isNotBlank() && password.length >= 10)))
                Primary(action, !waiting && ready) {
                    if (waiting) return@Primary
                    val ticket = invite.trim()
                    val scanned = preview
                    val origin = address
                    val mode =
                        when {
                            demo -> "demo"
                            create -> "register"
                            else -> "login"
                        }
                    val fields =
                        json(
                            "name" to name,
                            "handle" to handle,
                            "password" to password,
                            "invite" to if (create) ticket else "",
                            "space" to group,
                            "setup" to if (create) setup else "",
                        )
                    waiting = true
                    hub.run {
                        try {
                            hub.signin(origin, mode, fields)
                            if (mode == "login" && ticket.isNotEmpty())
                                hub.joinAfterSignIn(ticket, scanned)
                        } finally {
                            waiting = false
                        }
                    }
                }
                if (!demo && !first)
                    TextButton(onClick = { join = !join }, enabled = !waiting) {
                        Text(
                            if (join) localCopy("I already have an account")
                            else localCopy("Use an invitation")
                        )
                    }
            }
            if (waiting) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
    }
}
