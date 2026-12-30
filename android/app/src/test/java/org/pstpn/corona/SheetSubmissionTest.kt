package org.pstpn.corona

import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class SheetSubmissionTest {
    @Test
    fun lateInvitationCannotReplaceTheNextSheetOrReleaseItsSubmitLock() = runBlocking {
        val sheet = SheetSubmission()
        val first = CompletableDeferred<String>()
        val second = CompletableDeferred<String>()
        val links = mutableListOf<String>()
        val current = { true }
        fun invite(result: CompletableDeferred<String>) =
            launch(start = CoroutineStart.UNDISPATCHED) {
                sheet.run(current) { links += await { result.await() } }
            }

        val previous = invite(first)
        assertTrue(sheet.pending)
        sheet.run(current) { fail("Double submission") }
        sheet.dismiss()
        val latest = invite(second)
        first.complete("old")
        previous.join()
        assertTrue(previous.isCancelled)
        assertTrue(sheet.pending)
        assertTrue(links.isEmpty())
        second.complete("new")
        latest.join()
        assertEquals(listOf("new"), links)
        assertFalse(sheet.pending)
    }

    @Test
    fun joiningCannotOverrideANewerSwitchEvenIfItWasCancelled() = runBlocking {
        val sheet = SheetSubmission()
        val navigation = SpaceNavigation()
        val version = navigation.addressVersion
        val response = CompletableDeferred<Long>()
        val join =
            launch(start = CoroutineStart.UNDISPATCHED) {
                sheet.run({ navigation.permitsSend(version) }) {
                    await { response.await() }
                    fail("The previous join must not navigate")
                }
            }
        navigation.begin(SpaceTarget(3, "Weekend club"))
        navigation.cancel()
        response.complete(2)
        join.join()
        assertTrue(join.isCancelled)
        assertFalse(sheet.pending)
    }

    @Test
    fun aFailureOnTheCurrentSheetLeavesItRetryable() = runBlocking {
        val sheet = SheetSubmission()
        val failure = IOException("offline")
        val result =
            runCatching {
                sheet.run({ true }) {
                    await<Unit> { throw failure }
                }
            }
        assertSame(failure, result.exceptionOrNull())
        assertFalse(sheet.pending)
        var saved = false
        sheet.run({ true }) { saved = await { true } }
        assertTrue(saved)
    }
}
