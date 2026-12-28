package org.pstpn.corona

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.*
import android.bluetooth.le.*
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.os.SystemClock
import android.widget.MediaController
import android.widget.VideoView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.PickVisualMediaRequest
import androidx.annotation.RequiresApi
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import java.nio.ByteBuffer
import java.util.UUID
import kotlin.math.abs
import kotlinx.coroutines.delay

internal data class CinemaTick(val position: Int, val duration: Int, val playing: Boolean) {
    fun encode(): ByteArray =
        ByteBuffer.allocate(10).put(1).put(if (playing) 1 else 0).putInt(position).putInt(duration).array()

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

@Composable
internal fun NearbyCinemaButton() {
    if (Build.VERSION.SDK_INT < 31) return
    var show by remember { mutableStateOf(false) }
    TextButton(onClick = { show = true }, modifier = Modifier.fillMaxWidth()) {
        Text(localCopy("Watch nearby"), color = Iris)
    }
    if (show) Dialog(onDismissRequest = { show = false }) {
        NearbyCinema { show = false }
    }
}

@RequiresApi(31)
@Composable
private fun NearbyCinema(close: () -> Unit) {
    val context = LocalContext.current
    val movie = remember { VideoView(context) }
    val radio = remember { CinemaRadio(context, movie) }
    var ready by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf(false) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null && uri.scheme == "content") {
            selected = true
            movie.setOnPreparedListener { movie.seekTo(1); ready = true }
            movie.setOnErrorListener { _, _, _ -> radio.fail(localCopy("This recording could not be opened.")); true }
            movie.setVideoURI(uri)
        }
    }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (it.isNotEmpty() && it.values.all { ok -> ok }) radio.start()
        else radio.fail()
    }
    fun begin(owner: Boolean) {
        radio.host = owner
        permissions.launch(arrayOf(Manifest.permission.BLUETOOTH_CONNECT,
            if (owner) Manifest.permission.BLUETOOTH_ADVERTISE else Manifest.permission.BLUETOOTH_SCAN))
    }
    DisposableEffect(Unit) { onDispose { radio.close(); movie.stopPlayback() } }
    LaunchedEffect(radio.connected) {
        if (radio.connected && radio.host) {
            movie.setMediaController(MediaController(context))
            movie.start()
            while (radio.connected) {
                radio.send()
                delay(250)
            }
        } else if (radio.connected) {
            while (radio.connected) {
                if (SystemClock.elapsedRealtime() - radio.lastTick > 3000 && movie.isPlaying) movie.pause()
                delay(500)
            }
        }
    }
    Surface(shape = MaterialTheme.shapes.extraLarge, color = Coal) {
        Column(Modifier.verticalScroll(rememberScrollState()).animateContentSize().padding(22.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(localCopy("Watch nearby"), style = MaterialTheme.typography.headlineSmall)
            if (selected) {
                AndroidView(factory = { movie }, modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f))
            }
            if (radio.status.isEmpty()) {
                Text(localCopy("Both phones need the same movie. Bluetooth sends only the playback time."), color = Quiet)
                if (!selected) Button(onClick = {
                    pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly))
                }) { Text(localCopy("Choose from Photos")) }
                else if (!ready) LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                else {
                    Button(onClick = { begin(true) }) { Text(localCopy("Host a screening")) }
                    TextButton(onClick = { begin(false) }) { Text(localCopy("Join nearby")) }
                }
            } else {
                Text(radio.status, color = Pearl)
                radio.devices.keys.sorted().forEach { name ->
                    Button(onClick = { radio.join(name) }) { Text(name) }
                }
            }
            TextButton(onClick = close) { Text(localCopy("Close")) }
        }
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
    private val code = kotlin.random.Random.nextInt(100000,1000000).toString()
    private val main = Handler(Looper.getMainLooper())
    private var closed = false
    private var client: BluetoothGatt? = null
    private var publisher: BluetoothGattServer? = null
    private var viewer: BluetoothDevice? = null
    private var scanner: BluetoothLeScanner? = null
    private var advertiser: BluetoothLeAdvertiser? = null
    private val channel = BluetoothGattCharacteristic(clock, BluetoothGattCharacteristic.PROPERTY_NOTIFY, 0)
    val devices = mutableStateMapOf<String, BluetoothDevice>()
    var host = false
    var connected by mutableStateOf(false)
    var lastTick = 0L
    var status by mutableStateOf("")

    private fun dispatch(work: () -> Unit) {
        main.post { if (!closed) runCatching(work).onFailure { fail() } }
    }

    fun fail(text: String = localCopy("Bluetooth is unavailable. Check access and turn it on.")) {
        if (closed) return
        status = text
        close()
    }
    fun close() {
        closed = true
        connected = false
        devices.clear()
        if (movie.isPlaying) movie.pause()
        runCatching { scanner?.stopScan(search) }
        runCatching { advertiser?.stopAdvertising(announce) }
        runCatching { client?.close() }
        runCatching { publisher?.close() }
    }

    fun start() = dispatch {
        val adapter = checkNotNull(manager.adapter)
        check(adapter.isEnabled)
        if (host) {
            status = localCopy("Looking for a viewer…") + "  " + code
            advertiser = checkNotNull(adapter.bluetoothLeAdvertiser)
            val group = BluetoothGattService(service, BluetoothGattService.SERVICE_TYPE_PRIMARY)
            channel.addDescriptor(BluetoothGattDescriptor(notify, BluetoothGattDescriptor.PERMISSION_WRITE_ENCRYPTED))
            group.addCharacteristic(channel)
            publisher = checkNotNull(manager.openGattServer(hostContext, serverCallback))
            check(publisher?.addService(group) == true)
        } else {
            status = localCopy("Looking for a screening…")
            scanner = checkNotNull(adapter.bluetoothLeScanner)
            scanner?.startScan(listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(service)).build()),
                ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_BALANCED).build(), search)
        }
    }

    private val announce = object: AdvertiseCallback() {
        override fun onStartFailure(code: Int) = dispatch { fail() }
    }
    private val serverCallback = object: BluetoothGattServerCallback() {
        override fun onServiceAdded(result: Int, group: BluetoothGattService) = dispatch {
            check(result == BluetoothGatt.GATT_SUCCESS)
            val settings = AdvertiseSettings.Builder().setConnectable(true).build()
            val id = ParcelUuid(service)
            advertiser?.startAdvertising(settings, AdvertiseData.Builder().addServiceUuid(id).build(),
                AdvertiseData.Builder().addServiceData(id, code.toByteArray()).build(), announce)
        }
        override fun onDescriptorWriteRequest(device: BluetoothDevice, request: Int,
            desc: BluetoothGattDescriptor, prepared: Boolean, respond: Boolean, offset: Int, value: ByteArray) = dispatch {
            val allow = desc.uuid == notify && !prepared && offset == 0 && (viewer == null || viewer == device) &&
                value.contentEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
            if (respond) publisher?.sendResponse(device, request,
                if (allow) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_FAILURE, 0, null)
            if (allow) {
                viewer = device
                connected = true
                advertiser?.stopAdvertising(announce)
                status = "Bluetooth · " + code
            }
        }
        override fun onConnectionStateChange(device: BluetoothDevice, result: Int, state: Int) = dispatch {
            if (device == viewer && state == BluetoothProfile.STATE_DISCONNECTED)
                fail(localCopy("Connection ended. Open the screening again."))
        }
    }
    @Suppress("DEPRECATION")
    fun send() {
        val peer = viewer ?: return
        val time = movie.currentPosition
        val length = movie.duration
        if (length <= 0 || time !in 0..length) return
        val payload = CinemaTick(time, length, movie.isPlaying).encode()
        runCatching {
            if (Build.VERSION.SDK_INT >= 33) publisher?.notifyCharacteristicChanged(peer, channel, false, payload)
            else {
                channel.value = payload
                publisher?.notifyCharacteristicChanged(peer, channel, false)
            }
        }.onFailure { fail() }
    }
    private val search = object: ScanCallback() {
        override fun onScanFailed(error: Int) = dispatch { fail() }
        override fun onScanResult(type: Int, result: ScanResult) = dispatch {
            val data = result.scanRecord
            val name = data?.getServiceData(ParcelUuid(service))?.decodeToString() ?: data?.deviceName
            if (client == null && name != null && name.matches(Regex("[0-9]{6}"))) devices[name] = result.device
        }
    }

    fun join(code: String) = dispatch {
        val device = checkNotNull(devices[code])
        scanner?.stopScan(search)
        devices.clear()
        status = localCopy("Joining nearby…")
        client = checkNotNull(device.connectGatt(hostContext, false, receiver, BluetoothDevice.TRANSPORT_LE))
        main.postDelayed({ if (!closed && !connected) fail() }, 45000)
    }

    private fun receive(data: ByteArray) {
        val tick = CinemaTick.decode(data) ?: return
        lastTick = SystemClock.elapsedRealtime()
        if (abs(tick.duration - movie.duration) >= 500) {
            fail(localCopy("Choose the same recording on both phones."))
            return
        }
        if (abs(movie.currentPosition - tick.position) > (if (tick.playing) 320 else 60))
            movie.seekTo(tick.position)
        if (tick.playing && !movie.isPlaying) movie.start()
        if (!tick.playing && movie.isPlaying) movie.pause()
    }

    private val receiver = object: BluetoothGattCallback() {
        override fun onConnectionStateChange(gatt: BluetoothGatt, result: Int, state: Int) = dispatch {
            if (state == BluetoothProfile.STATE_CONNECTED) check(gatt.discoverServices())
            else if (state == BluetoothProfile.STATE_DISCONNECTED)
                fail(localCopy("Connection ended. Open the screening again."))
        }
        @Suppress("DEPRECATION")
        override fun onServicesDiscovered(gatt: BluetoothGatt, result: Int) = dispatch {
            val item = checkNotNull(gatt.getService(service)?.getCharacteristic(clock))
            val desc = checkNotNull(item.getDescriptor(notify))
            check(gatt.setCharacteristicNotification(item, true))
            val value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            if (Build.VERSION.SDK_INT >= 33) check(gatt.writeDescriptor(desc, value) == BluetoothStatusCodes.SUCCESS)
            else { desc.value = value; check(gatt.writeDescriptor(desc)) }
        }
        override fun onDescriptorWrite(gatt: BluetoothGatt, desc: BluetoothGattDescriptor, result: Int) = dispatch {
            check(result == BluetoothGatt.GATT_SUCCESS)
            status = localCopy("Host controls playback")
            connected = true
        }
        override fun onCharacteristicChanged(gatt: BluetoothGatt, ch: BluetoothGattCharacteristic, value: ByteArray) =
            dispatch { if (ch.uuid == clock) receive(value) }
        @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
        override fun onCharacteristicChanged(gatt: BluetoothGatt, ch: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT < 33 && ch.uuid == clock) ch.value?.clone()?.let { data -> dispatch { receive(data) } }
        }
    }
}
