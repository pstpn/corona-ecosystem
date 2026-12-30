package org.pstpn.corona

import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class ServerCheckTest {
    @Test
    fun cancelAndRetryEvenTheSameAddressRejectsALateResult() = runBlocking {
        val probe = ServerCheck()
        val slow = CompletableDeferred<String>()
        val selected = mutableListOf<String>()
        probe.start(this, { withContext(NonCancellable) { slow.await() } }) { selected += it }
        yield()
        assertTrue(probe.running)
        probe.cancel(localCopy("Connection cancelled."))
        assertFalse(probe.running)
        probe.start(this, { "second" }) { selected += it }
        yield()
        slow.complete("first")
        yield()
        assertEquals(listOf("second"), selected)
        assertFalse(probe.running)
        assertEquals("", probe.problem)
    }

    @Test
    fun staleFailureCannotReplaceAnActiveCheckAfterEditingOrScanning() = runBlocking {
        val probe = ServerCheck()
        val old = CompletableDeferred<String>()
        val next = CompletableDeferred<String>()
        val selected = mutableListOf<String>()
        probe.start(this, { withContext(NonCancellable) { old.await() } }) { selected += it }
        yield()
        probe.cancel()
        probe.start(this, { next.await() }) { selected += it }
        probe.start(this, { "duplicate" }) { selected += it }
        old.completeExceptionally(IOException("offline"))
        yield()
        assertTrue(probe.running)
        assertEquals("", probe.problem)
        next.complete("scan")
        yield()
        assertEquals(listOf("scan"), selected)
    }

    @Test
    fun aFailedCheckIsRetryableAndDoesNotShowTransportDetails() = runBlocking {
        val probe = ServerCheck()
        probe.start<String>(this, { throw IOException("network details") }) { fail() }
        yield()
        assertFalse(probe.running)
        assertEquals(
            localCopy("Connection interrupted. Check your server and try again."),
            probe.problem,
        )
        var accepted = false
        probe.start(this, { true }) { accepted = it }
        yield()
        assertTrue(accepted)
        assertTrue(probe.problem.isEmpty())
    }
}
