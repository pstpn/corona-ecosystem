package org.pstpn.corona

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.*
import android.bluetooth.le.*
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.os.SystemClock
import android.widget.MediaController
import android.widget.VideoView
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.nio.ByteBuffer
import java.util.UUID
import kotlin.math.abs
import kotlinx.coroutines.delay

internal data class CinemaTick(val position: Int, val duration: Int, val playing: Boolean) {
    fun encode(): ByteArray =
        ByteBuffer.allocate(10)
            .put(1)
            .put(if (playing) 1 else 0)
            .putInt(position)
            .putInt(duration)
            .array()

    companion object {
        fun decode(bytes: ByteArray): CinemaTick? {
            if (bytes.size != 10 || bytes[0].toInt() != 1 || bytes[1].toInt() !in 0..1) return null
            val data = ByteBuffer.wrap(bytes, 2, 8)
            val position = data.int
            val duration = data.int
            if (duration !in 1..604800000 || position !in 0..duration) return null
            return CinemaTick(position, duration, bytes[1].toInt() == 1)
        }
    }
}

internal enum class CinemaPhase {
    Setup,
    Looking,
    Joining,
    Live,
    Recovering,
    Interrupted,
    Failed,
}

// The video belongs to the screening, not to an individual Bluetooth link.
// In particular, reconnecting must never restart a paused host.
internal class CinemaSession {
    var phase by mutableStateOf(CinemaPhase.Setup)
        private set

    var expanded by mutableStateOf(false)
    var started by mutableStateOf(false)
        private set

    var position = 1
        private set

    var playing = false
        private set

    var waitingForClock by mutableStateOf(false)
        private set

    fun look() {
        phase = CinemaPhase.Looking
    }

    fun join() {
        phase = CinemaPhase.Joining
    }

    fun connected(host: Boolean) {
        if (phase !in setOf(CinemaPhase.Looking, CinemaPhase.Joining, CinemaPhase.Recovering))
            return
        if (!started) playing = host
        waitingForClock = !host && started
        started = true
        phase = CinemaPhase.Live
    }

    fun update(time: Int, running: Boolean) {
        if (phase != CinemaPhase.Live || time < 0) return
        position = time
        playing = running
        waitingForClock = false
    }

    fun clockStalled() {
        if (phase == CinemaPhase.Live) waitingForClock = true
    }

    fun recover() {
        if (
            phase == CinemaPhase.Live ||
                phase == CinemaPhase.Joining ||
                phase == CinemaPhase.Interrupted
        ) {
            waitingForClock = false
            phase = CinemaPhase.Recovering
        }
    }

    fun timeout() {
        if (phase == CinemaPhase.Recovering) phase = CinemaPhase.Interrupted
    }

    fun canRetry(error: Throwable) =
        phase == CinemaPhase.Recovering && error is IllegalStateException

    fun fail() {
        waitingForClock = false
        phase = CinemaPhase.Failed
    }
}

private val LocalOpenCinema = staticCompositionLocalOf<() -> Unit> { {} }
internal val LocalCinemaCover = compositionLocalOf { false }

@Composable
internal fun NearbyCinemaHost(content: @Composable () -> Unit) {
    var show by remember { mutableStateOf(false) }
    Surface(Modifier.fillMaxSize(), color = Coal) {
        CompositionLocalProvider(
            LocalOpenCinema provides { show = true },
            LocalCinemaCover provides show,
        ) { content() }
    }
    if (show && Build.VERSION.SDK_INT >= 31)
        Dialog(
            onDismissRequest = { show = false },
            properties =
                DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = false,
                    decorFitsSystemWindows = false,
                ),
        ) {
            NearbyCinema { show = false }
        }
}

@Composable
internal fun NearbyCinemaButton() {
    if (Build.VERSION.SDK_INT < 31) return
    TextButton(
        onClick = LocalOpenCinema.current,
        modifier = Modifier.fillMaxWidth().heightIn(min = CoronaStyle.minimumTarget),
    ) {
        Icon(Icons.Outlined.PlayArrow, null, Modifier.size(19.dp), tint = Iris)
        Spacer(Modifier.width(CoronaStyle.compact))
        Text(localCopy("Watch nearby"), color = Pearl)
    }
}

@RequiresApi(31)
@Composable
private fun NearbyCinema(close: () -> Unit) {
    val context = LocalContext.current
    val movie = remember(context) { VideoView(context) }
    val controls = remember(context) { MediaController(context) }
    var radio by remember(context, movie) { mutableStateOf(CinemaRadio(context, movie)) }
    val session = radio.session
    var ready by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf(false) }
    var selection by remember { mutableIntStateOf(0) }
    var aspect by remember { mutableFloatStateOf(16f / 9f) }
    fun clearSelection() {
        selection++
        movie.setOnPreparedListener(null)
        movie.setOnErrorListener(null)
        movie.stopPlayback()
        selected = false
        ready = false
        aspect = 16f / 9f
    }
    val selectedMovie: (Uri?) -> Unit = { uri ->
        if (uri != null && uri.scheme == "content") {
            val request = ++selection
            selected = true
            ready = false
            movie.setOnPreparedListener { player ->
                if (request != selection) return@setOnPreparedListener
                if (player.videoWidth > 0 && player.videoHeight > 0)
                    aspect = player.videoWidth.toFloat() / player.videoHeight
                val current = radio.session
                movie.seekTo(current.position)
                ready = true
                if (
                    current.phase == CinemaPhase.Live &&
                        current.playing &&
                        !current.waitingForClock
                )
                    movie.start()
            }
            movie.setOnErrorListener { _, _, _ ->
                if (request != selection) return@setOnErrorListener true
                radio.fail(localCopy("This recording could not be opened."))
                ready = false
                true
            }
            movie.setVideoURI(uri)
        }
    }
    val pick =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia(), selectedMovie)
    val file =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument(), selectedMovie)
    val permissions =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            if (it.isNotEmpty() && it.values.all { ok -> ok }) radio.start() else radio.fail()
        }
    fun begin(owner: Boolean) {
        radio.host = owner
        permissions.launch(
            arrayOf(
                Manifest.permission.BLUETOOTH_CONNECT,
                if (owner) Manifest.permission.BLUETOOTH_ADVERTISE
                else Manifest.permission.BLUETOOTH_SCAN,
            )
        )
    }

    DisposableEffect(movie, controls) {
        onDispose {
            controls.hide()
            movie.stopPlayback()
        }
    }
    val currentRadio = radio
    DisposableEffect(currentRadio) { onDispose { currentRadio.close() } }
    LaunchedEffect(currentRadio, session.phase) {
        when (session.phase) {
            CinemaPhase.Live -> {
                if (currentRadio.host) {
                    if (session.playing) movie.start()
                    while (session.phase == CinemaPhase.Live) {
                        currentRadio.send()
                        delay(250)
                    }
                } else {
                    while (session.phase == CinemaPhase.Live) {
                        currentRadio.checkClock()
                        delay(500)
                    }
                }
            }
            CinemaPhase.Joining -> {
                delay(45_000)
                currentRadio.interrupted()
            }
            CinemaPhase.Recovering -> {
                repeat(8) {
                    currentRadio.reconnect()
                    delay(2_500)
                }
                currentRadio.timeout()
            }
            else -> Unit
        }
    }
    if (session.started && currentRadio.host) {
        DisposableEffect(controls, movie, currentRadio) {
            movie.setMediaController(controls)
            onDispose {
                controls.hide()
                movie.setMediaController(null)
            }
        }
        SideEffect(session.phase) { controls.isEnabled = session.phase == CinemaPhase.Live }
    }
    val full = session.expanded
    BackHandler { if (full) session.expanded = false else close() }
    Surface(
        modifier =
            if (full) Modifier.fillMaxSize()
            else Modifier.safeDrawingPadding().padding(16.dp).widthIn(max = 540.dp),
        shape = if (full) RectangleShape else RoundedCornerShape(CoronaStyle.radiusLarge),
        color = if (full) Color.Black else Coal,
    ) {
        val layout =
            if (full) Modifier.fillMaxSize()
            else
                Modifier.verticalScroll(rememberScrollState())
                    .animateContentSize()
                    .padding(CoronaStyle.inset)
        Column(layout, verticalArrangement = Arrangement.spacedBy(CoronaStyle.gap)) {
            if (!full) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        localCopy("Watch nearby"),
                        Modifier.weight(1f).semantics { heading() },
                        style = MaterialTheme.typography.headlineSmall,
                    )
                    CloseSheet(close)
                }
            }
            if (selected) {
                Box(
                    if (full) Modifier.fillMaxSize()
                    else Modifier.fillMaxWidth().aspectRatio(16f / 9f),
                    contentAlignment = Alignment.Center,
                ) {
                    AndroidView(factory = { movie }, modifier = Modifier.aspectRatio(aspect))
                    if (session.started) {
                        TextButton(
                            onClick = { session.expanded = !full },
                            modifier =
                                Modifier.align(Alignment.TopEnd)
                                    .safeDrawingPadding()
                                    .padding(CoronaStyle.compact)
                                    .heightIn(min = CoronaStyle.minimumTarget),
                            colors =
                                ButtonDefaults.textButtonColors(
                                    containerColor = Color.Black.copy(.76f)
                                ),
                        ) {
                            Text(
                                if (full) localCopy("Exit full screen")
                                else localCopy("Full screen"),
                                color = Pearl,
                            )
                        }
                    }
                    if (full && (session.phase != CinemaPhase.Live || session.waitingForClock))
                        Surface(
                            modifier =
                                Modifier.align(Alignment.BottomCenter)
                                    .safeDrawingPadding()
                                    .padding(CoronaStyle.inset),
                            color = Color.Black.copy(.82f),
                            shape = RoundedCornerShape(CoronaStyle.radius),
                        ) {
                            CinemaStatus(radio)
                        }
                }
            }
            if (full) return@Column
            if (session.phase == CinemaPhase.Setup) {
                if (!selected) {
                    if (!compactList()) CallRibbon(active = true)
                    Text(
                        localCopy("No internet needed"),
                        style = MaterialTheme.typography.titleLarge,
                        color = Pearl,
                    )
                }
                Text(
                    localCopy(
                        "Both phones need the same movie. Bluetooth sends only the playback time."
                    ),
                    color = Quiet,
                )
                when {
                    !selected -> {
                        Button(
                            onClick = {
                            pick.launch(
                                PickVisualMediaRequest(
                                    ActivityResultContracts.PickVisualMedia.VideoOnly
                                )
                            )
                            },
                            modifier = Modifier.fillMaxWidth().heightIn(min = CoronaStyle.minimumTarget)
                                .semantics { contentDescription = localCopy("Choose from Photos") },
                            shape = RoundedCornerShape(CoronaStyle.radius),
                            colors = ButtonDefaults.buttonColors(containerColor = Iris, contentColor = Coal),
                        ) {
                            Text(localCopy("From Photos"))
                        }
                        OutlinedButton(
                            onClick = { file.launch(arrayOf("video/*")) },
                            modifier =
                                Modifier.fillMaxWidth().heightIn(min = CoronaStyle.minimumTarget)
                                    .semantics { contentDescription = localCopy("Choose from Files") },
                            shape = RoundedCornerShape(CoronaStyle.radius),
                        ) {
                            Text(localCopy("From Files"))
                        }
                    }
                    !ready -> {
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth().semantics {
                                contentDescription = localCopy("Preparing video…")
                            }
                        )
                        TextButton(onClick = ::clearSelection) { Text(localCopy("Cancel")) }
                    }
                    else -> {
                        Primary(localCopy("Host a screening")) { begin(true) }
                        OutlinedButton(
                            onClick = { begin(false) },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(localCopy("Join nearby"))
                        }
                        TextButton(onClick = ::clearSelection) { Text(localCopy("Choose another video")) }
                    }
                }
            } else {
                CinemaStatus(radio)
                for (name in radio.devices.keys.sorted()) {
                    Button(onClick = { radio.join(name) }) { Text(name) }
                }
                if (session.phase == CinemaPhase.Failed)
                    TextButton(
                        onClick = {
                            if (!ready) clearSelection()
                            radio = CinemaRadio(context, movie)
                        }
                    ) {
                        Text(localCopy("Retry"))
                    }
            }
        }
    }
}

@RequiresApi(31)
@Composable
private fun CinemaStatus(radio: CinemaRadio) {
    val session = radio.session
    val message =
        when {
            session.phase == CinemaPhase.Interrupted ->
                localCopy("Connection lost") + ". " + localCopy("Keep both devices nearby.")
            session.phase == CinemaPhase.Recovering || session.waitingForClock ->
                localCopy("Reconnecting…")
            else -> radio.status
        }
    Row(
        Modifier.padding(horizontal = CoronaStyle.gap, vertical = CoronaStyle.compact),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            message,
            Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite },
            color = Pearl,
        )
        if (session.phase == CinemaPhase.Interrupted)
            TextButton(onClick = session::recover) { Text(localCopy("Retry")) }
    }
}

// One paired viewer. Only clock packets can cross this service, never a
// content URI or video bytes. Bluetooth permissions are requested on demand.
@SuppressLint("MissingPermission")
@RequiresApi(31)
private class CinemaRadio(context: Context, private val movie: VideoView) {
    private val manager = context.getSystemService(BluetoothManager::class.java)
    private val hostContext = context.applicationContext
    private val service = UUID.fromString("8EEDE373-3605-4207-9DDC-4405DF0A8149")
    private val clock = UUID.fromString("0B0B0403-FC81-4097-AE26-37A517462410")
    private val notify = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
    private val code = kotlin.random.Random.nextInt(100000, 1000000).toString()
    private val main = Handler(Looper.getMainLooper())
    private var closed = false
    private var client: BluetoothGatt? = null
    private var selectedHost: BluetoothDevice? = null
    private var publisher: BluetoothGattServer? = null
    private var viewer: BluetoothDevice? = null
    private var scanner: BluetoothLeScanner? = null
    private var advertiser: BluetoothLeAdvertiser? = null
    private var advertising = false
    private val channel =
        BluetoothGattCharacteristic(clock, BluetoothGattCharacteristic.PROPERTY_NOTIFY, 0)
    val devices = mutableStateMapOf<String, BluetoothDevice>()
    val session = CinemaSession()
    var host = false
    private var lastTick = 0L
    var status by mutableStateOf("")

    private fun dispatch(work: () -> Unit) {
        main.post {
            if (closed) return@post
            runCatching(work).onFailure { error ->
                // A failed GATT discovery or subscription during recovery
                // releases this attempt. The original retry deadline stays put.
                if (session.canRetry(error)) {
                    if (!host) closeClient()
                } else fail()
            }
        }
    }

    fun fail(text: String = localCopy("Bluetooth is unavailable. Check access and turn it on.")) {
        if (closed) return
        status = text
        session.fail()
        close()
    }

    fun close() {
        closed = true
        main.removeCallbacksAndMessages(null)
        devices.clear()
        if (movie.isPlaying) movie.pause()
        runCatching { scanner?.stopScan(search) }
        stopAdvertising()
        closeClient()
        runCatching { publisher?.close() }
    }

    private fun closeClient() {
        val previous = client
        client = null
        runCatching { previous?.disconnect() }
        runCatching { previous?.close() }
    }

    fun interrupted() {
        if (closed || session.phase == CinemaPhase.Interrupted) return
        if (!host) closeClient()
        if (session.phase == CinemaPhase.Recovering) return
        if (host && movie.duration > 0) session.update(movie.currentPosition, movie.isPlaying)
        if (movie.isPlaying) movie.pause()
        session.recover()
    }

    // Keep the original encrypted subscription and peer restrictions. Never
    // switch to another nearby screening just because its code is visible.
    fun reconnect() = dispatch {
        if (session.phase != CinemaPhase.Recovering) return@dispatch
        if (host) {
            if (!advertising) advertise()
        } else if (client == null) connect(checkNotNull(selectedHost))
    }

    fun timeout() = dispatch {
        if (session.phase != CinemaPhase.Recovering) return@dispatch
        if (host) stopAdvertising() else closeClient()
        session.timeout()
    }

    fun checkClock() {
        val stale = SystemClock.elapsedRealtime() - lastTick
        if (stale > 3_000) {
            session.clockStalled()
            if (movie.isPlaying) movie.pause()
            if (stale > 12_000) interrupted()
        }
    }

    fun start() = dispatch {
        val adapter = checkNotNull(manager.adapter)
        check(adapter.isEnabled)
        session.look()
        if (host) {
            status = localCopy("Looking for a viewer…") + "  " + code
            advertiser = checkNotNull(adapter.bluetoothLeAdvertiser)
            val group = BluetoothGattService(service, BluetoothGattService.SERVICE_TYPE_PRIMARY)
            channel.addDescriptor(
                BluetoothGattDescriptor(notify, BluetoothGattDescriptor.PERMISSION_WRITE_ENCRYPTED)
            )
            group.addCharacteristic(channel)
            publisher = checkNotNull(manager.openGattServer(hostContext, serverCallback))
            check(publisher?.addService(group) == true)
        } else {
            status = localCopy("Looking for a screening…")
            scanner = checkNotNull(adapter.bluetoothLeScanner)
            scanner?.startScan(
                listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(service)).build()),
                ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_BALANCED).build(),
                search,
            )
        }
    }

    private val announce =
        object : AdvertiseCallback() {
            override fun onStartFailure(code: Int) = dispatch {
                if (code == ADVERTISE_FAILED_ALREADY_STARTED) return@dispatch
                advertising = false
                if (session.phase == CinemaPhase.Looking) fail()
            }
        }

    private fun advertise() {
        val settings = AdvertiseSettings.Builder().setConnectable(true).build()
        val id = ParcelUuid(service)
        advertiser?.startAdvertising(
            settings,
            AdvertiseData.Builder().addServiceUuid(id).build(),
            AdvertiseData.Builder().addServiceData(id, code.toByteArray()).build(),
            announce,
        )
        advertising = true
    }

    private fun stopAdvertising() {
        if (!advertising) return
        advertising = false
        runCatching { advertiser?.stopAdvertising(announce) }
    }

    private val serverCallback =
        object : BluetoothGattServerCallback() {
            override fun onServiceAdded(result: Int, group: BluetoothGattService) = dispatch {
                check(result == BluetoothGatt.GATT_SUCCESS)
                advertise()
            }

            override fun onDescriptorWriteRequest(
                device: BluetoothDevice,
                request: Int,
                desc: BluetoothGattDescriptor,
                prepared: Boolean,
                respond: Boolean,
                offset: Int,
                value: ByteArray,
            ) = dispatch {
                val allow =
                    session.phase != CinemaPhase.Interrupted &&
                        desc.uuid == notify &&
                        !prepared &&
                        offset == 0 &&
                        (viewer == null || viewer == device) &&
                        value.contentEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                if (respond)
                    publisher?.sendResponse(
                        device,
                        request,
                        if (allow) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_FAILURE,
                        0,
                        null,
                    )
                if (allow) {
                    viewer = device
                    session.connected(host = true)
                    stopAdvertising()
                    status = "Bluetooth · " + code
                }
            }

            override fun onConnectionStateChange(device: BluetoothDevice, result: Int, state: Int) =
                dispatch {
                    if (device == viewer && state == BluetoothProfile.STATE_DISCONNECTED)
                        interrupted()
                }
        }

    @Suppress("DEPRECATION")
    fun send() {
        val peer = viewer ?: return
        val time = movie.currentPosition
        val length = movie.duration
        if (length <= 0 || time !in 0..length) return
        session.update(time, movie.isPlaying)
        val payload = CinemaTick(time, length, movie.isPlaying).encode()
        runCatching {
            if (Build.VERSION.SDK_INT >= 33)
                publisher?.notifyCharacteristicChanged(peer, channel, false, payload)
            else {
                channel.value = payload
                publisher?.notifyCharacteristicChanged(peer, channel, false)
            }
        }
            .onFailure { fail() }
    }

    private val search =
        object : ScanCallback() {
            override fun onScanFailed(error: Int) = dispatch { fail() }

            override fun onScanResult(type: Int, result: ScanResult) = dispatch {
                val data = result.scanRecord
                val name =
                    data?.getServiceData(ParcelUuid(service))?.decodeToString() ?: data?.deviceName
                if (
                    session.phase == CinemaPhase.Looking &&
                        name != null &&
                        name.matches(Regex("[0-9]{6}"))
                )
                    devices[name] = result.device
            }
        }

    fun join(code: String) = dispatch {
        val device = devices[code] ?: return@dispatch
        scanner?.stopScan(search)
        devices.clear()
        selectedHost = device
        session.join()
        status = localCopy("Joining nearby…")
        connect(device)
    }

    @Suppress("DEPRECATION")
    private fun connect(device: BluetoothDevice) {
        client =
            checkNotNull(
                if (Build.VERSION.SDK_INT >= 37) {
                    val settings =
                        BluetoothGattConnectionSettings.Builder()
                            .setAutoConnectEnabled(false)
                            .setTransport(BluetoothDevice.TRANSPORT_LE)
                            .build()
                    device.connectGatt(settings, hostContext.mainExecutor, receiver)
                } else
                    device.connectGatt(hostContext, false, receiver, BluetoothDevice.TRANSPORT_LE)
            )
    }

    private fun receive(data: ByteArray) {
        if (session.phase != CinemaPhase.Live) return
        val tick = CinemaTick.decode(data) ?: return
        if (movie.duration <= 0) return
        if (abs(tick.duration - movie.duration) >= 500) {
            fail(localCopy("Choose the same recording on both phones."))
            return
        }
        lastTick = SystemClock.elapsedRealtime()
        session.update(tick.position, tick.playing)
        if (abs(movie.currentPosition - tick.position) > (if (tick.playing) 320 else 60))
            movie.seekTo(tick.position)
        if (tick.playing && !movie.isPlaying) movie.start()
        if (!tick.playing && movie.isPlaying) movie.pause()
    }

    private val receiver =
        object : BluetoothGattCallback() {
            override fun onConnectionStateChange(gatt: BluetoothGatt, result: Int, state: Int) =
                dispatch {
                    if (gatt !== client) return@dispatch
                    if (state == BluetoothProfile.STATE_CONNECTED) check(gatt.discoverServices())
                    else if (state == BluetoothProfile.STATE_DISCONNECTED) interrupted()
                }

            @Suppress("DEPRECATION")
            override fun onServicesDiscovered(gatt: BluetoothGatt, result: Int) = dispatch {
                if (gatt !== client) return@dispatch
                check(result == BluetoothGatt.GATT_SUCCESS)
                val item = checkNotNull(gatt.getService(service)?.getCharacteristic(clock))
                val desc = checkNotNull(item.getDescriptor(notify))
                check(gatt.setCharacteristicNotification(item, true))
                val value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                if (Build.VERSION.SDK_INT >= 33)
                    check(gatt.writeDescriptor(desc, value) == BluetoothStatusCodes.SUCCESS)
                else {
                    desc.value = value
                    check(gatt.writeDescriptor(desc))
                }
            }

            override fun onDescriptorWrite(
                gatt: BluetoothGatt,
                desc: BluetoothGattDescriptor,
                result: Int,
            ) = dispatch {
                if (gatt !== client || desc.uuid != notify) return@dispatch
                check(result == BluetoothGatt.GATT_SUCCESS)
                status = localCopy("Host controls playback")
                lastTick = SystemClock.elapsedRealtime()
                session.connected(host = false)
            }

            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                ch: BluetoothGattCharacteristic,
                value: ByteArray,
            ) = dispatch { if (gatt === client && ch.uuid == clock) receive(value) }

            @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                ch: BluetoothGattCharacteristic,
            ) {
                if (Build.VERSION.SDK_INT < 33 && ch.uuid == clock)
                    ch.value?.clone()?.let { data ->
                        dispatch { if (gatt === client) receive(data) }
                    }
            }
        }
}
