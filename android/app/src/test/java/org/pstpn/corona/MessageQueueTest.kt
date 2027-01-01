package org.pstpn.corona

import java.io.IOException
import kotlinx.coroutines.*
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class MessageQueueTest {
    private val history = ChatHistory().apply { selectRoom(7, 1) }
    private val draft = history.draft
    private val posts = mutableListOf<OutgoingMessage>()

    private fun CoroutineScope.send(
        body: String,
        eligible: () -> Boolean = { history.draft === draft },
        original: suspend (Long) -> Reply? = { throw AssertionError("Unexpected quote lookup") },
        after: Long = 0,
        submit: suspend (OutgoingMessage) -> Unit = {},
    ): Deferred<Boolean> {
        draft.text = body
        return async(start = CoroutineStart.UNDISPATCHED) {
            draft.sendIfCurrent(
                eligible, original, author = 3, after = after,
                onQueued = { it.departure = 120L },
            ) {
                posts.add(it)
                submit(it)
            }
        }
    }

    @Test(timeout = 5000)
    fun eachTapReleasesTextAndQuoteEvenWhileTheFirstQuoteIsBeingChecked() = runBlocking {
        val firstQuote = Reply(12, "Iris", "Where?")
        val nextQuote = Reply(19, "Mara", "What time?")
        val validate = CompletableDeferred<Reply?>()
        val response = CompletableDeferred<Unit>()
        val started = CompletableDeferred<Unit>()
        draft.reply = firstQuote
        val first = send("Park", original = { validate.await() }) {
            started.complete(Unit)
            response.await()
        }
        assertEquals("", draft.text)
        assertNull(draft.reply)
        val second = send("Near the lake")
        draft.reply = nextQuote
        val third = send("Six", original = { nextQuote })
        assertEquals("", draft.text)
        assertNull(draft.reply)
        assertFalse(draft.canRecord)
        assertTrue(posts.isEmpty())
        assertEquals(listOf("Six", "Near the lake", "Park"), draft.localRows(emptyList()).map { it.raw })
        assertEquals(3, draft.queued.map { it.message.clientId }.distinct().size)
        draft.text = "Next draft"
        validate.complete(firstQuote)
        started.await()
        assertEquals(listOf("Park"), posts.map { it.text })
        response.complete(Unit)
        assertTrue(awaitAll(first, second, third).all { it })
        assertEquals(listOf("Park", "Near the lake", "Six"), posts.map { it.text })
        assertEquals(listOf(12L, 0L, 19L), posts.map { it.replyId })
        assertEquals("Next draft", draft.text)
        assertTrue(draft.queued.isEmpty())
    }

    @Test(timeout = 5000)
    fun aMatchingWatchReceiptAdvancesTheQueueBeforeHttpAndNeverReplaysTheEntrance() = runBlocking {
        history.load(HistoryUpdate.Current) { json("messages" to JSONArray()) }
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        val second = send("Two")
        val active = checkNotNull(draft.pending)
        val id = active.message.clientId
        assertFalse(draft.acknowledge(2, id))
        assertFalse(draft.acknowledge(3, "different device"))
        assertFalse(draft.acknowledge(3, draft.queued.last().message.clientId))
        assertEquals(1, posts.size)
        val row = json("id" to 15, "user" to 3, "client" to id, "text" to "One")
        val page = json("messages" to JSONArray().put(row))
        history.load(HistoryUpdate.Newer) { page }
        assertTrue(second.await())
        assertFalse(first.isCompleted)
        val arrival = checkNotNull(history.change)
        assertTrue(arrival.sent)
        assertEquals(120L, arrival.departure)
        history.accepted(15, 123, json("id" to 3), active)
        assertSame(arrival, history.change)
        history.finishMotion(arrival)
        history.load(HistoryUpdate.Current) { page }
        assertNull(history.change)
        response.completeExceptionally(IOException("Lost receipt"))
        assertTrue(first.await())
        assertEquals(listOf("One", "Two"), posts.map { it.text })
        assertTrue(draft.empty)
        assertEquals(listOf(15L), history.messages.map { it.id })
        assertFalse(history.hasIncomingAfter(12L, 3L))
        assertTrue(history.hasIncomingAfter(12L, 4L))
        assertFalse(history.hasIncomingAfter(15L, 4L))
    }

    @Test(timeout = 5000)
    fun aTimeoutNeverRetriesItselfOrStopsAnotherExplicitMessage() = runBlocking {
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        val second = send("Two")
        val third = send("Three")
        draft.text = "Four"
        response.completeExceptionally(IOException())
        assertFalse(first.await())
        assertTrue(second.await())
        assertTrue(third.await())
        assertEquals(listOf("One", "Two", "Three"), posts.map { it.text })
        assertEquals("Four", draft.text)
        val failed = draft.failed.single()
        assertEquals("Delivery not confirmed", failed.problem)
        assertTrue(draft.sendIfCurrent({ true }, { null }, author = 3, retry = failed) { posts.add(it) })
        assertEquals(posts.first().clientId, posts.last().clientId)
        assertEquals("Four", draft.text)
        assertTrue(draft.failed.isEmpty())
    }

    @Test(timeout = 5000)
    fun aLateReceiptCanSettleARetryThatHasNotReachedTheHead() = runBlocking {
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        val next = CompletableDeferred<Unit>()
        val second = send("Two") { next.await() }
        response.completeExceptionally(IOException())
        assertFalse(first.await())
        val failed = draft.failed.single()
        val retry = async(start = CoroutineStart.UNDISPATCHED) {
            draft.sendIfCurrent({ true }, { null }, author = 3, retry = failed) { fail("Already delivered") }
        }
        assertTrue(draft.acknowledge(3, failed.message.clientId))
        assertTrue(retry.await())
        next.complete(Unit)
        assertTrue(second.await())
        assertTrue(draft.empty)
        assertEquals(2, posts.size)
    }

    @Test(timeout = 5000)
    fun changingRoomsAndReturningCannotResumeAnOldQueue() = runBlocking {
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        val second = send("Two")
        val third = send("Three")
        draft.text = "Unfinished"
        history.selectRoom(7, 2)
        val other = history.draft
        other.text = "Other room"
        history.selectRoom(7, 1)
        assertSame(draft, history.draft)
        assertFalse(second.await())
        assertFalse(third.await())
        response.complete(Unit)
        assertTrue(first.await())
        assertEquals(listOf("One"), posts.map { it.text })
        assertEquals(listOf("Two", "Three"), draft.failed.map { it.raw })
        assertEquals("Unfinished", draft.text)
        assertEquals("Other room", other.text)
        history.clear()
        history.selectRoom(7, 1)
        assertTrue(history.draft.empty)
    }

    @Test(timeout = 5000)
    fun lossOfRightsStopsRequestsBeforeTheyCanLeaveTheDevice() = runBlocking {
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        val second = send("Two")
        val third = send("Three")
        draft.text = "My draft"
        response.completeExceptionally(ServiceError(403, "Restricted"))
        assertFalse(awaitAll(first, second, third).any { it })
        assertEquals(listOf("One"), posts.map { it.text })
        assertEquals(listOf("One", "Two", "Three"), draft.failed.map { it.raw })
        assertEquals("My draft", draft.text)
        assertFalse(draft.sendIfCurrent({ true }, { null }, author = 99, retry = draft.failed.first()) { fail() })
        assertEquals(3, draft.failed.size)
    }

    @Test(timeout = 5000)
    fun aDeletedOriginalCannotTakeOverTheNextDraftOrStopItsSuccessor() = runBlocking {
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        draft.reply = Reply(4, "Iris", "Deleted")
        val second = send("Two", original = { null })
        val third = send("Three")
        draft.text = "Next"
        draft.reply = Reply(5, "Tess", "Current")
        response.complete(Unit)
        assertEquals(listOf(true, false, true), awaitAll(first, second, third))
        assertEquals(listOf("One", "Three"), posts.map { it.text })
        assertTrue(posts.all { it.replyId == 0L })
        val missing = draft.failed.single()
        assertEquals(4L, missing.message.replyId)
        assertEquals("That reply is no longer available.", missing.problem)
        draft.detachMissingReply(missing)
        assertEquals(0L, draft.failed.single().message.replyId)
        assertEquals("Next", draft.text)
        assertEquals(5L, draft.reply?.id)
    }

    @Test(timeout = 5000)
    fun oldServersCanHideOnlyAnExactPreviewAndNeverConfirmByText() = runBlocking {
        val response = CompletableDeferred<Unit>()
        val first = send("One", after = 8) { response.await() }
        val row = json("id" to 9, "user" to 3, "text" to "One")
        assertTrue(draft.localRows(listOf(row)).isEmpty())
        assertTrue(draft.sending)
        row.put("client", "another device")
        assertEquals(1, draft.localRows(listOf(row)).size)
        row.remove("client")
        row.put("text", "Different")
        assertEquals(1, draft.localRows(listOf(row)).size)
        assertFalse(draft.acknowledge(3, ""))
        response.complete(Unit)
        assertTrue(first.await())
    }

    @Test
    fun anUnrelatedResponseCannotCreateALocalRow() {
        val message = OutgoingMessage("One", 0)
        assertTrue(json("id" to 2).confirms(message, 3, 7))
        val receipt = json("id" to 2, "user" to 3, "room" to 7, "client" to message.clientId)
        assertTrue(receipt.confirms(message, 3, 7))
        assertFalse(receipt.confirms(message, 4, 7))
        assertFalse(receipt.confirms(message, 3, 8))
        assertFalse(receipt.confirms(message.copy(clientId = "another"), 3, 7))
    }

    @Test
    fun aReplacedDraftKeepsTheUncertainRowAndIgnoresItsLateReceipt() = runBlocking {
        assertFalse(send("Same") { throw IOException() }.await())
        val first = draft.failed.single()
        assertEquals("Same", draft.text)
        draft.text = ""
        draft.text = "Same"
        assertTrue(draft.acknowledge(3, first.message.clientId))
        assertEquals("Same", draft.text)
        assertTrue(draft.failed.isEmpty())
        assertFalse(send("Another") { throw IOException() }.await())
        assertTrue(send("Different").await())
        assertEquals("Another", draft.failed.single().raw)
    }

    @Test
    fun retryingAnEarlierFailureDoesNotConsumeAnIdenticalRetypedDraft() = runBlocking {
        assertFalse(send("Same") { throw IOException() }.await())
        val failed = draft.failed.single()
        draft.text = ""
        draft.text = "Same"
        assertTrue(draft.sendIfCurrent({ true }, { null }, author = 3, retry = failed) {
            assertEquals(failed.message.clientId, it.clientId)
        })
        assertEquals("Same", draft.text)
        assertTrue(draft.failed.isEmpty())
    }

    @Test(timeout = 5000)
    fun cancellingOneWaitingCoroutineCannotReleaseTheNextBeforeTheActivePost() = runBlocking {
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        val second = send("Two")
        val third = send("Three")
        second.cancelAndJoin()
        assertEquals(listOf("One"), posts.map { it.text })
        assertEquals("Two", draft.failed.single().raw)
        response.complete(Unit)
        assertTrue(first.await())
        assertTrue(third.await())
        assertEquals(listOf("One", "Three"), posts.map { it.text })
    }

    @Test(timeout = 5000)
    fun aChangedSessionIsCheckedAgainBeforeResolvingAQueuedQuote() = runBlocking {
        var current = true
        val response = CompletableDeferred<Unit>()
        val first = send("One") { response.await() }
        val quote = Reply(8, "Iris", "Where?")
        draft.reply = quote
        val second = send("Two", eligible = { current })
        current = false
        response.complete(Unit)
        assertTrue(first.await())
        assertFalse(second.await())
        current = true
        assertEquals(listOf("One"), posts.map { it.text })
        assertEquals("Two", draft.text)
        assertEquals(8L, draft.reply?.id)
        assertEquals("Not sent", draft.failed.single().problem)
        val failed = draft.failed.single()
        assertTrue(draft.sendIfCurrent({ current }, { quote }, author = 3, retry = failed) { posts.add(it) })
        assertEquals(listOf("One", "Two"), posts.map { it.text })
    }
}
