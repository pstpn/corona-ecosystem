package org.pstpn.corona

import androidx.compose.runtime.*
import kotlinx.coroutines.Job

internal data class SpaceTarget(
    val id: Long,
    val name: String,
    val destination: Destination? = null,
    val room: Long? = null,
)

// Returning from the system picker must still mean the same account, visible
// product and room, even if a later switch came back to the original path.
internal data class UploadTarget(
    val service: Service,
    val source: Destination,
    val path: String,
    val version: Long,
)

// Only the latest request may publish a snapshot. A background membership
// refresh cannot take ownership of a user's switch or revive a cancelled one.
internal class SpaceNavigation {
    class Request(val target: SpaceTarget?, val job: Job?)

    private var latest: Request? = null
    var addressVersion by mutableLongStateOf(0L)
        private set

    fun changeAddress() {
        addressVersion++
    }

    fun permitsSend(version: Long) = pending == null && addressVersion == version

    var pending by mutableStateOf<SpaceTarget?>(null)
        private set

    var failed by mutableStateOf<SpaceTarget?>(null)
        private set

    fun begin(target: SpaceTarget? = null, job: Job? = null): Request? {
        if (target == null && pending != null) return null
        val previous = latest
        val request = Request(target, if (target != null) job else null)
        latest = request
        if (target != null) {
            changeAddress()
            pending = target
            failed = null
            if (previous?.job !== job) previous?.job?.cancel()
        }
        return request
    }

    fun current(request: Request) = latest === request && request.job?.isActive != false

    fun finish(request: Request, error: Boolean = false): Boolean {
        if (latest !== request) return false
        latest = null
        pending = null
        if (request.target != null && error) failed = request.target
        return request.job?.isActive != false
    }

    fun cancel() {
        failed = null
        if (pending == null) return
        val job = latest?.job
        latest = null
        pending = null
        job?.cancel()
    }

    fun reset() {
        cancel()
        changeAddress()
        latest = null
    }
}
