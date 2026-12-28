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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.core.net.toUri
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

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
    val scan =
        rememberLauncherForActivityResult(ScanContract()) { result ->
            val value = result.contents.orEmpty()
            if (value.startsWith("corona://") || value.startsWith("https://")) address = value
            else if (value.isNotEmpty())
                hub.problem = localCopy("This is not a Corona connection code.")
        }
    fun connectNow() {
        if (waiting) return
        val input = address
        waiting = true
        hub.run {
            try {
                val (origin, code) = Service.address(input)
                val server = Service(origin)
                val info = server.api("/status")
                check(info.name == "Corona") { localCopy("Check the server address.") }
                val canJoin = !info.optBoolean("demo") && !info.optBoolean("needsSetup")
                val pending = if (canJoin) server.previewInvitation(code) else null
                if (address != input) return@run
                preview = pending
                usedInvitation = canJoin && code.isNotEmpty() && pending == null
                invite = pending?.code.orEmpty()
                join = pending != null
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
            else hub.problem = localCopy("Local network access is required for Nearby.")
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
        preview = null
        usedInvitation = false
        password = ""
        setup = ""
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
                val height = LocalWindowInfo.current.containerSize.height
                if (height >= with(LocalDensity.current) { 520.dp.roundToPx() }) {
                    Glow(195)
                    Text(
                        localCopy("Your people,\nin one place"),
                        fontSize = 42.sp,
                        lineHeight = 44.sp,
                        letterSpacing = (-1.5).sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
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
                NearbyCinemaButton()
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
                    TextButton(onClick = { join = !join }) {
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
