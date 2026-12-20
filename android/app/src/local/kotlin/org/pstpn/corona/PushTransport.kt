package org.pstpn.corona

// The default build keeps notifications on the device.
internal object PushTransport {
    suspend fun installation(): String? = null
}
