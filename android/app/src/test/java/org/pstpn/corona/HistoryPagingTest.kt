package org.pstpn.corona

import java.io.IOException
import kotlinx.coroutines.*
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class HistoryPagingTest {
    private val chat = ChatHistory().apply { selectRoom(7, 1) }

    private fun post(id: Long, body: String = "Post $id") =
        json("id" to id, "room" to 7, "name" to "Mara", "user" to 3, "text" to body)

    private fun page(ids: LongRange, more: Boolean = false): Obj {
        val rows = JSONArray()
        for (id in ids) rows.put(post(id))
        return json("messages" to rows, "more" to more)
    }

    private fun ids() = chat.messages.map { it.id }

    @Test
    fun anArrivalAndAPrependBothFinishWhileRepeatedPrependUsesOnePage() = runBlocking {
        chat.load(HistoryUpdate.Current) { page(61L..120, more = true) }
        val response = CompletableDeferred<Obj>()
        val first = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Older) {
                assertEquals("?before=61", it)
                response.await()
            }
        }
        val second = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Older) { error("Repeated page request") }
        }
        val arrival = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Newer) {
                assertEquals("?after=120", it)
                page(121L..121)
            }
        }
        response.complete(page(1L..60))
        joinAll(first, second, arrival)
        assertEquals((1L..121).toList(), ids())
        assertFalse(chat.hasEarlier)
        assertTrue(chat.caughtUp)
    }

    @Test
    fun returningToTheSameRoomDoesNotWaitForOrPublishItsOldRequests() = runBlocking {
        val stale = CompletableDeferred<Obj>()
        val old = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Current) { stale.await() }
        }
        val queued = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Newer) { error("Request belonged to the old room") }
        }
        chat.selectRoom(7, 2)
        chat.load(HistoryUpdate.Current) { page(4L..8) }
        chat.selectRoom(7, 1)
        chat.load(HistoryUpdate.Current) { page(11L..70, more = true) }
        stale.complete(page(1L..5))
        joinAll(old, queued)
        assertEquals((11L..70).toList(), ids())
        assertTrue(chat.caughtUp)
    }

    @Test
    fun reconnectWithAGapKeepsTheReadingWindowUntilExplicitJump() = runBlocking {
        chat.load(HistoryUpdate.Current) { page(61L..120, more = true) }
        chat.load(HistoryUpdate.Older) { page(1L..60) }
        chat.reading.apply {
            following = false
            message = 38
            offset = 19
            newest = 120
        }
        val requests = mutableListOf<String>()
        chat.load(HistoryUpdate.Current) {
            requests.add(it)
            if (it.isEmpty()) page(501L..560, more = true) else page(61L..120, more = true)
        }
        assertEquals(listOf("", "?before=121"), requests)
        assertEquals((1L..120).toList(), ids())
        assertEquals(38L, chat.reading.message)
        assertEquals(19, chat.reading.offset)
        assertTrue(chat.inArchive)
        assertFalse(chat.caughtUp)
        assertTrue(chat.newWhileReading)
        chat.load(HistoryUpdate.Newer) { error("Must not fetch the gap") }
        chat.load(HistoryUpdate.Latest) {
            assertEquals("", it)
            page(502L..561, more = true)
        }
        assertEquals((502L..561).toList(), ids())
        assertTrue(chat.caughtUp)
        assertFalse(chat.newWhileReading)
        assertNull(chat.change)
    }

    @Test
    fun returningToAnOldChannelDistinguishesAnArchiveFromANewArrival() = runBlocking {
        chat.reading.apply {
            following = false
            message = 45
            offset = 27
            newest = 160
        }
        chat.selectRoom(8, 1)
        chat.selectRoom(7, 1)
        chat.load(HistoryUpdate.Current) {
            when (it) {
                "" -> page(101L..160, more = true)
                "?before=46" -> page(1L..45)
                else -> error(it)
            }
        }
        assertTrue(chat.inArchive)
        assertFalse(chat.newWhileReading)
        chat.observeLatest(160)
        assertFalse(chat.newWhileReading)
        chat.observeLatest(161)
        assertTrue(chat.newWhileReading)
        assertEquals(27, chat.reading.offset)
        assertEquals(45L, chat.messages.last().id)
    }

    @Test
    fun editsAndDeletesReachOldRowsAndTheirQuotes() = runBlocking {
        chat.load(HistoryUpdate.Current) {
            page(61L..120, more = true).apply {
                getJSONArray("messages").getJSONObject(0)
                    .put("reply", 2L).put("replyName", "Mara").put("replyText", "Post 2")
            }
        }
        chat.load(HistoryUpdate.Older) { page(1L..60) }
        chat.draft.reply = Reply(2, "Mara", "Post 2")
        chat.reconcile(2) { post(2, "Changed").put("edited", 992L) }
        chat.confirmedChange(2, "Late save", 991L)
        assertEquals("Changed", chat.message(2)?.text("text"))
        assertEquals("Changed", chat.message(61)?.text("replyText"))
        assertEquals("Changed", chat.draft.reply?.text)
        chat.reconcile(2) { null }
        assertNull(chat.message(2))
        assertEquals("", chat.message(61)?.text("replyName"))
        assertTrue(chat.draft.reply?.unavailable == true)
        assertEquals(119, chat.messages.size)
    }

    @Test
    fun aChangeReplyCannotLandInTheNextMembership() = runBlocking {
        chat.load(HistoryUpdate.Current) { page(1L..2) }
        val result = CompletableDeferred<Obj?>()
        val task = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.reconcile(2) { result.await() }
        }
        chat.selectRoom(7, 2)
        chat.load(HistoryUpdate.Current) { page(1L..2) }
        result.complete(null)
        task.join()
        assertNotNull(chat.message(2))
        assertNull(chat.change)
    }

    @Test
    fun returningFromTheBackgroundRefreshesTheViewingWindowAndKeepsTheMiddle() = runBlocking {
        chat.load(HistoryUpdate.Current) { page(121L..180, more = true) }
        chat.load(HistoryUpdate.Older) { page(61L..120, more = true) }
        chat.load(HistoryUpdate.Older) { page(1L..60) }
        chat.reading.apply {
            following = false
            message = 32
            newest = 180
        }
        chat.observeLatest(183)
        assertFalse(chat.caughtUp)
        chat.load(HistoryUpdate.Current) {
            when (it) {
                "" -> page(124L..183, more = true)
                "?before=33" -> page(1L..32).apply {
                    getJSONArray("messages").getJSONObject(21).put("text", "Changed while away")
                    getJSONArray("messages").remove(8)
                }
                else -> error(it)
            }
        }
        assertEquals((1L..183).toList() - 9L, ids())
        assertEquals("Changed while away", chat.message(22)?.text("text"))
        assertTrue(chat.caughtUp)
        assertFalse(chat.hasEarlier)
        assertFalse(chat.inArchive)
    }

    @Test
    fun movingBeforeAReceiptReturnsCannotReplaceAnArchiveWithTheLiveTail() = runBlocking {
        chat.reading.apply {
            following = false
            message = 38
            offset = 19
            newest = 155
        }
        chat.load(HistoryUpdate.Current) {
            if (it.isEmpty()) page(96L..155, more = true) else page(1L..38)
        }
        val anchor = chat.reading.anchor()
        val delayed = CompletableDeferred<Obj>()
        val jump = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Latest, { anchor.unchanged(chat.reading) }) { delayed.await() }
        }
        // The first drag frame has arrived, but not the final pixel offset.
        chat.reading.userScrolled()
        delayed.complete(page(97L..156, more = true))
        jump.join()
        assertTrue(chat.inArchive)
        assertTrue(chat.newWhileReading)
        assertEquals((1L..38).toList(), ids())
    }

    @Test
    fun receiptDoesNotHideInterveningMessagesOrAdvanceReadReceipts() = runBlocking {
        chat.load(HistoryUpdate.Current) { page(1L..10) }
        val send = PendingMessage(OutgoingMessage("Sent", 0), "Sent", null, 3, 10)
        chat.accepted(74, 123, json("id" to 3, "name" to "Mara"), send)
        assertEquals("Sent", chat.message(74)?.text("text"))
        assertFalse(chat.caughtUp)
        val pending = CompletableDeferred<Obj>()
        val call = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Newer) {
                when (it) {
                    "?after=10" -> page(11L..70, more = true)
                    "?after=70" -> pending.await()
                    else -> error(it)
                }
            }
        }
        assertFalse(chat.caughtUp)
        assertEquals((1L..70).toList() + 74L, ids())
        pending.complete(page(71L..75))
        call.join()
        assertEquals((1L..75).toList(), ids())
        assertTrue(chat.caughtUp)
    }

    @Test
    fun aLocalEditDuringPagingDoesNotDiscardThePageOrUndoTheEdit() = runBlocking {
        chat.load(HistoryUpdate.Current) { page(61L..120, more = true) }
        val old = CompletableDeferred<Obj>()
        var attempts = 0
        val read = launch(start = CoroutineStart.UNDISPATCHED) {
            chat.load(HistoryUpdate.Older) {
                assertEquals("?before=61", it)
                if (++attempts == 1) old.await() else page(1L..60)
            }
        }
        chat.confirmedChange(100, "Kept", 301)
        old.complete(page(1L..60))
        read.join()
        assertEquals((1L..120).toList(), ids())
        assertEquals("Kept", chat.message(100)?.text("text"))
    }

    @Test
    fun interruptedCatchUpKeepsItsCursorAndDoesNotAcknowledgePartialHistory() = runBlocking {
        chat.load(HistoryUpdate.Current) { page(1L..5) }
        val failure = runCatching {
            chat.load(HistoryUpdate.Newer) {
                if (it == "?after=5") page(6L..65, more = true) else throw IOException()
            }
        }
        assertTrue(failure.exceptionOrNull() is IOException)
        assertFalse(chat.caughtUp)
        chat.load(HistoryUpdate.Newer) {
            assertEquals("?after=65", it)
            page(66L..68)
        }
        assertTrue(chat.caughtUp)
        assertEquals((1L..68).toList(), ids())
    }
}
