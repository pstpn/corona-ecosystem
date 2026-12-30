package org.pstpn.corona

import androidx.compose.runtime.*
import java.io.IOException
import kotlinx.coroutines.*

// Only the read-only status check can be interrupted. Authentication and
// registration keep their separate single-submit guard.
internal class ServerCheck {
    private var request by mutableStateOf<Job?>(null)
    val running
        get() = request != null

    var problem by mutableStateOf("")
        private set

    fun cancel(message: String = "") {
        val previous = request
        request = null
        previous?.cancel()
        problem = message
    }

    fun <T> start(scope: CoroutineScope, inspect: suspend () -> T, accept: (T) -> Unit) {
        if (running) return
        problem = ""
        val task =
            scope.launch(start = CoroutineStart.LAZY) {
                try {
                    val result = inspect()
                    ensureActive()
                    if (request === coroutineContext.job) accept(result)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (request === coroutineContext.job && isActive) {
                        problem =
                            if (e is IOException && e !is ServiceError)
                                localCopy(
                                    "Connection interrupted. Check your server and try again."
                                )
                            else e.message ?: localCopy("Check the server address.")
                    }
                } finally {
                    if (request === coroutineContext.job) request = null
                }
            }
        request = task
        if (!task.start() && request === task) request = null
    }
}
