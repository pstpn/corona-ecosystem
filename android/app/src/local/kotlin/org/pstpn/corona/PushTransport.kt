package org.pstpn.corona

// The default build keeps notifications on the device.
internal object PushTransport {
    val available = false

    suspend fun installation(): String? = null
}
