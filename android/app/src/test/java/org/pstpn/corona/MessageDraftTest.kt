package org.pstpn.corona

import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class MessageDraftTest {
    @Test
    fun aFailureAndRetryStayInTheirRoomAndReuseTheOriginalReply() = runBlocking {
        val drafts = ChannelDrafts()
        drafts.switchTo(7, 1)
        val old = drafts.current
        val quote = Reply(8, "Sam", "When?")
        old.text = "  Sunset "
        old.reply = quote
        val response = CompletableDeferred<Unit>()
        val sending = async(start = CoroutineStart.UNDISPATCHED) {
            old.sendIfCurrent({ true }, { quote }, author = 99L) { response.await() }
        }
        val oldClient = checkNotNull(old.pending).message.clientId
        drafts.switchTo(7, 2)
        drafts.current.text = "Elsewhere"
        response.completeExceptionally(IOException("timeout"))
        assertFalse(sending.await())
        assertNull(drafts.current.failure)
        assertEquals("Elsewhere", drafts.current.text)
        drafts.switchTo(7, 1)
        assertSame(old, drafts.current)
        assertEquals("  Sunset ", old.text)
        assertEquals(quote, old.reply)
        val failed = checkNotNull(old.failure)
        assertTrue(old.inComposer(failed))
        assertTrue(old.sendIfCurrent({ true }, { quote }, author = 99L, retry = failed) {
            assertEquals(oldClient, it.clientId)
            assertEquals(8L, it.replyId)
        })
        assertTrue(old.empty)
    }

    @Test
    fun aMissingQuoteIsStillReportedWhenItsTextWasChangedWhileChecking() = runBlocking {
        val draft = MessageDraft()
        draft.text = "Before"
        draft.reply = Reply(8, "Sam", "When?")
        val check = CompletableDeferred<Reply?>()
        val sending = async(start = CoroutineStart.UNDISPATCHED) {
            draft.sendIfCurrent({ true }, { check.await() }) { fail() }
        }
        draft.text = "After"
        check.complete(null)
        assertFalse(sending.await())
        assertNull(draft.reply)
        assertEquals("After", draft.text)
        assertTrue(draft.canSend)
        assertEquals("Before", draft.failure?.message?.text)
        assertEquals("That reply is no longer available.", draft.failure?.problem)
    }

    @Test
    fun aRejectedWriteDiffersFromAnAmbiguousTimeoutAndDoesNotMutateTheNextDraft() = runBlocking {
        val draft = MessageDraft()
        draft.text = "First"
        val rejected =
            draft.sendIfCurrent({ true }, { null }, author = 8) {
                draft.text = "Next"
                throw ServiceError(400, "Invalid")
            }
        assertFalse(rejected)
        val failed = checkNotNull(draft.failure)
        assertEquals("Not sent", failed.problem)
        assertEquals("First", failed.raw)
        assertFalse(draft.inComposer(failed))
        draft.dismissFailure(failed)
        assertNull(draft.failure)
        assertEquals("Next", draft.text)
    }

    @Test
    fun aDeletedReplyNeedsAnExplicitDetachBeforeResendingItsBody() = runBlocking {
        val draft = MessageDraft()
        val quote = Reply(8, "Sam", "When?")
        draft.reply = quote
        draft.text = "Yes"
        assertFalse(draft.sendIfCurrent({ true }, { quote }, author = 7) {
            draft.text = "Later"
            throw ServiceError(400, localCopy("That reply is no longer available."))
        })
        val failure = checkNotNull(draft.failure)
        assertEquals("That reply is no longer available.", failure.problem)
        draft.detachMissingReply(failure)
        val plain = checkNotNull(draft.failure)
        assertEquals("Yes", plain.raw)
        assertEquals(0L, plain.message.replyId)
        assertNotEquals(failure.message.clientId, plain.message.clientId)
        assertTrue(draft.sendIfCurrent({ true }, { null }, author = 7, retry = plain) {
            assertEquals("Yes", it.text)
            assertEquals(0L, it.replyId)
        })
        assertEquals("Later", draft.text)
    }

    @Test
    fun anInlineEditKeepsTheOriginalDraftAndQuoteAcrossRoomsAndCancellation() {
        val channels = ChannelDrafts()
        channels.switchTo(7, 1)
        val draft = channels.current
        val quote = Reply(8, "Sam", "When?")
        draft.text = "After dark"
        draft.reply = quote
        assertTrue(draft.beginEdit(5, "earlier", 127))
        val editor = checkNotNull(draft.edit)
        editor.text = "later"
        assertFalse(draft.canSend)
        assertFalse(draft.beginEdit(6, "another"))
        channels.switchTo(7, 2)
        assertNull(channels.current.edit)
        assertTrue(channels.current.empty)
        channels.switchTo(7, 1)
        assertSame(editor, channels.current.edit)
        assertEquals("later", editor.text)
        assertEquals(127L, editor.previousEdit)
        draft.finishEdit(editor)
        assertEquals("After dark", draft.text)
        assertEquals(quote, draft.reply)
        assertTrue(draft.canSend)
    }

    @Test
    fun savingAnEditRestoresTheUpdatedQuoteAndCannotCloseAnotherEditor() = runBlocking {
        val history = ChatHistory()
        history.selectRoom(7, 1)
        val draft = history.draft
        draft.text = "Thanks"
        draft.reply = Reply(8, "Sam", "When?")
        draft.beginEdit(8, "When?")
        val editor = checkNotNull(draft.edit)
        assertFalse(editor.canSave)
        editor.text = "  Where? "
        val saved = editor.save({ true }, { "When?" }) { assertEquals("Where?", it) }
        assertTrue(saved)
        draft.finishEdit(editor)
        history.confirmedChange(8, "Where?", 234L)
        assertEquals("Thanks", draft.text)
        assertEquals("Where?", draft.reply?.text)
        assertTrue(draft.beginEdit(9, "later"))
        draft.finishEdit(editor)
        assertEquals(9L, draft.edit?.id)
        history.confirmedChange(9, null)
        assertNull(draft.edit)
        assertEquals("Thanks", draft.text)
    }

    @Test
    fun aStaleEditCannotOverwriteAnotherDeviceOrLoseTheLocalText() = runBlocking {
        val editor = MessageEdit(4, "First", 271L)
        editor.text = "Mine"
        assertFalse(editor.save({ true }, { "Second" }) { fail() })
        assertEquals("Message changed. Reopen it to edit.", editor.error)
        assertFalse(editor.save({ true }, { "First" }) { throw ServiceError(409, "changed") })
        assertEquals("Message changed. Reopen it to edit.", editor.error)
        assertFalse(editor.save({ true }, { null }) { fail() })
        assertEquals("Message no longer available.", editor.error)
        assertEquals("Mine", editor.text)
        assertFalse(editor.saving)
        editor.text = "📷".repeat(8_001)
        assertFalse(editor.canSave)
    }

    @Test
    fun lateValidationAndAnAmbiguousSaveCannotProduceASecondPatch() = runBlocking {
        val editor = MessageEdit(4, "First", 0)
        editor.text = "Second"
        var current = true
        val checked = CompletableDeferred<String>()
        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            editor.save({ current }, { checked.await() }) { fail() }
        }
        assertTrue(editor.saving)
        assertFalse(editor.save({ true }, { "First" }) { fail() })
        current = false
        checked.complete("First")
        assertFalse(pending.await())
        assertFalse(editor.save({ true }, { "First" }) { throw IOException() })
        assertEquals("Save failed", editor.error)
        assertTrue(editor.save({ true }, { "Second" }) { fail("Already applied") })
        assertNull(editor.error)
    }

    @Test
    fun aSlowWriteClearsTheFieldOnceAndPreservesAnIdenticalNewDraft() = runBlocking {
        val draft = MessageDraft().apply { text = "Yes" }
        val response = CompletableDeferred<Unit>()
        val sent = mutableListOf<OutgoingMessage>()
        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            draft.sendIfCurrent({ true }, { null }, author = 8, after = 31) {
                sent += it
                response.await()
            }
        }
        assertTrue(draft.pending?.submitted == true)
        assertEquals("Yes", draft.pending?.message?.text)
        assertEquals("", draft.text)
        draft.text = "Yes"
        assertFalse(draft.sendIfCurrent({ true }, { null }) { fail("Duplicate") })
        response.complete(Unit)
        assertTrue(pending.await())
        assertEquals(1, sent.size)
        assertNull(draft.pending)
        assertEquals("Yes", draft.text)
        assertTrue(draft.canSend)
    }

    @Test
    fun theWatchCanConfirmBeforeHttpAndCannotConsumeAnotherUsersMessage() = runBlocking {
        val draft = MessageDraft().apply { text = "Yes" }
        val response = CompletableDeferred<Unit>()
        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            draft.sendIfCurrent({ true }, { null }, author = 8) { response.await() }
        }
        val id = checkNotNull(draft.pending).message.clientId
        assertFalse(draft.acknowledge(7, id))
        assertFalse(draft.acknowledge(8, ""))
        assertFalse(draft.acknowledge(8, "different"))
        assertTrue(draft.sending)
        assertTrue(draft.acknowledge(8, id))
        assertFalse(draft.sending)
        draft.text = "Next"
        response.completeExceptionally(IOException("timeout"))
        assertTrue(pending.await())
        assertNull(draft.failure)
        assertEquals("Next", draft.text)
    }

    @Test
    fun retriesUseTheSameIdAndNeverReplaceNewTyping() = runBlocking {
        val draft = MessageDraft().apply { text = "First" }
        val response = CompletableDeferred<Unit>()
        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            draft.sendIfCurrent({ true }, { null }, author = 9) { response.await() }
        }
        val first = checkNotNull(draft.pending)
        draft.text = "Next"
        draft.reply = Reply(4, "Tess", "Where?")
        response.completeExceptionally(IOException("timeout"))
        assertFalse(pending.await())
        assertEquals("Delivery not confirmed", first.problem)
        assertSame(first, draft.failure)
        assertTrue(draft.sendIfCurrent({ true }, { null }, author = 9, retry = first) {
            assertEquals(first.message.clientId, it.clientId)
            assertEquals("First", it.text)
        })
        assertNull(draft.failure)
        assertEquals("Next", draft.text)
        assertEquals(4L, draft.reply?.id)
        assertFalse(draft.sendIfCurrent({ true }, { null }, retry = first) { fail() })
    }

    @Test
    fun aLaterReceiptClearsOnlyAnUnchangedRestoredDraft() = runBlocking {
        for (newer in listOf(false, true)) {
            val draft = MessageDraft().apply { text = "First" }
            assertFalse(draft.sendIfCurrent({ true }, { null }, author = 9) { throw IOException() })
            assertEquals("First", draft.text)
            val failed = checkNotNull(draft.failure)
            if (newer) draft.text = "Next"
            assertTrue(draft.acknowledge(9, failed.message.clientId))
            assertNull(draft.failure)
            assertEquals(if (newer) "Next" else "", draft.text)
        }
    }

    @Test
    fun editingTheNextReplyCannotChangeTheOneBeingValidated() = runBlocking {
        val draft = MessageDraft()
        val quote = Reply(5, "Tess", "Saturday?")
        draft.text = "Yes"
        draft.reply = quote
        val check = CompletableDeferred<Reply>()
        val sent = mutableListOf<OutgoingMessage>()
        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            draft.sendIfCurrent({ true }, { check.await() }) { sent += it }
        }
        assertEquals("", draft.text)
        assertNull(draft.reply)
        draft.text = "Later"
        draft.reply = Reply(8, "Mara", "Where?")
        check.complete(quote)
        assertTrue(pending.await())
        assertEquals(5L, sent.single().replyId)
        assertEquals("Yes", sent.single().text)
        assertNull(draft.failure)
        assertEquals("Later", draft.text)
        assertEquals(8L, draft.reply?.id)
    }

    @Test
    fun aSwitchDuringQuoteValidationCannotDeliverToThePreviousRoom() = runBlocking {
        val navigation = SpaceNavigation()
        val drafts = ChannelDrafts()
        drafts.switchTo(7, 1)
        val draft = drafts.current
        val quote = Reply(12, "Iris", "Where?")
        draft.text = "North ridge"
        draft.reply = quote
        val check = CompletableDeferred<Reply?>()
        val sent = mutableListOf<OutgoingMessage>()
        val eligible = { navigation.pending == null && drafts.current === draft }
        val sending =
            async(start = CoroutineStart.UNDISPATCHED) {
                draft.sendIfCurrent(eligible, { check.await() }) { sent += it }
            }
        assertTrue(draft.sending)
        navigation.begin(SpaceTarget(2, "Weekend club"))
        check.complete(quote)
        assertFalse(sending.await())
        assertFalse(draft.sending)
        assertFalse(
            draft.sendIfCurrent(
                eligible,
                {
                    fail("Unexpected read")
                    null
                },
            ) {
                sent += it
            }
        )
        navigation.cancel()
        drafts.switchTo(7, 2)
        assertFalse(draft.sendIfCurrent(eligible, { quote }) { sent += it })
        assertTrue(sent.isEmpty())
        drafts.switchTo(7, 1)
        assertTrue(draft.sendIfCurrent(eligible, { quote }) { sent += it })
        assertEquals(12L, sent.single().replyId)
        assertEquals("North ridge", sent.single().text)
    }

    @Test
    fun serverDeletionBeforeAndAfterTheQuoteCheckKeepsTheDraft() = runBlocking {
        for (alreadyDeleted in listOf(true, false)) {
            val draft = MessageDraft()
            val quote = Reply(4, "Iris", "Saturday?")
            draft.reply = quote
            draft.text = "Yes"
            val result =
                draft.sendIfCurrent({ true }, { if (alreadyDeleted) null else quote }) {
                    if (alreadyDeleted) fail("Missing original must prevent the POST")
                    throw ServiceError(400, localCopy("That reply is no longer available."))
                }
            assertFalse(result)
            assertFalse(draft.sending)
            assertFalse(draft.canSend)
            assertEquals("Yes", draft.text)
            assertTrue(draft.reply?.unavailable == true)
        }
    }

    @Test
    fun switchingChannelsKeepsRepliesSeparateAndLogoutClearsThem() {
        val drafts = ChannelDrafts()
        drafts.switchTo(1)
        drafts.current.text = "I can bring the tripod"
        drafts.current.reply = Reply(8, "Sam", "What do we need?")
        drafts.switchTo(2)
        assertTrue(drafts.current.empty)
        drafts.current.text = "See you at six"
        drafts.switchTo(1)
        assertEquals(8L, drafts.current.reply?.id)
        assertEquals("I can bring the tripod", drafts.current.text)
        drafts.clear()
        for (room in 1L..2L) {
            drafts.switchTo(room)
            assertTrue(drafts.current.empty)
        }
    }

    @Test
    fun aLateResponseDoesNotClearAnotherChannel() {
        val drafts = ChannelDrafts()
        drafts.switchTo(12)
        val old = drafts.current
        old.text = "Same text"
        val pending = checkNotNull(old.startSend())
        assertNull(old.startSend())
        drafts.switchTo(34)
        drafts.current.text = "Same text"
        old.finishSend(pending, delivered = true)
        assertEquals("Same text", drafts.current.text)
        drafts.switchTo(12)
        assertTrue(drafts.current.empty)
    }

    @Test
    fun onlyAnUnchangedRetryReusesTheClientId() {
        val draft = MessageDraft()
        draft.text = "First"
        val first = checkNotNull(draft.startSend())
        draft.finishSend(first, delivered = false)
        val retry = checkNotNull(draft.startSend())
        assertEquals(first.clientId, retry.clientId)
        draft.finishSend(retry, delivered = false)
        draft.reply = Reply(5, "Tess", "Which photo?")
        val changed = checkNotNull(draft.startSend())
        assertNotEquals(first.clientId, changed.clientId)
        draft.text = "Second"
        draft.finishSend(changed, delivered = true)
        assertEquals("Second", draft.text)
    }

    @Test
    fun deletedQuoteBlocksSendingUntilExplicitlyRemoved() {
        val draft = MessageDraft()
        draft.reply = Reply(8, "Iris", "Are we going?")
        draft.text = "Yes"
        draft.confirmReply(8, null)
        assertEquals(8L, draft.reply?.id)
        assertTrue(draft.reply?.unavailable == true)
        assertNull(draft.startSend())
        assertEquals("Yes", draft.text)
        draft.reply = null
        assertEquals(0L, draft.startSend()?.replyId)
    }

    @Test
    fun delayedQuoteCheckOrSendCannotRewriteNewEdits() {
        val draft = MessageDraft()
        draft.reply = Reply(4, "Iris", "Saturday?")
        draft.text = "Yes"
        val sending = checkNotNull(draft.startSend())
        draft.text = "Yes"
        draft.reply = Reply(5, "Tess", "Sunday?")
        draft.confirmReply(4, null)
        draft.finishSend(sending, delivered = true)
        assertEquals("Yes", draft.text)
        assertEquals(5L, draft.reply?.id)
        assertTrue(draft.canSend)
        draft.confirmReply(5, Reply(5, "Tess", "Monday?"))
        assertEquals("Monday?", draft.reply?.text)
    }

    @Test
    fun limitMatchesServerUnicodeCodePoints() {
        val draft = MessageDraft()
        draft.text = "  \n"
        assertNull(draft.startSend())
        draft.text = "📷".repeat(8000)
        assertTrue(draft.canSend)
        draft.text += "!"
        assertTrue(draft.tooLong)
        assertNull(draft.startSend())
    }
}
