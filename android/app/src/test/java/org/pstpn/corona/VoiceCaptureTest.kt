package org.pstpn.corona

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class VoiceCaptureTest {
    @get:Rule val folder = TemporaryFolder()

    private fun target(source: Destination = Destination.Chat) =
        UploadTarget(Service("https://example.invalid"), source, "/spaces/7/files?room=42", 8)

    @Test
    fun onlyARecordedChatTakeUsesTheVoiceParameterEvenWithIdenticalNames() = runBlocking {
        val store = AttachmentStore(folder.root)
        val ordinary = store.stage("voice.m4a", 3) { byteArrayOf(1, 2, 3).inputStream() }
        val take = store.newTake()
        store.openTake(take).use { it.write(byteArrayOf(1, 2, 3)) }
        val recorded = store.recorded(take).content
        assertEquals(ordinary.name, recorded.name)
        assertFalse(ordinary.voice)
        assertTrue(recorded.voice)
        assertEquals(RecordingStyle.File, recordingStyle(ordinary.voice))
        assertEquals(RecordingStyle.Voice, recordingStyle(recorded.voice))
        assertEquals("/spaces/7/files?room=42&name=voice.m4a", target().attachmentPath(ordinary.name, ordinary.voice))
        assertEquals("/spaces/7/files?room=42&name=voice.m4a&voice=1",
            target().attachmentPath(recorded.name, recorded.voice))
        assertThrows(IllegalArgumentException::class.java) {
            target(Destination.Drive).attachmentPath(recorded.name, recorded.voice)
        }
        assertThrows(IllegalArgumentException::class.java) { target().attachmentPath("renamed.mp3", true) }
        store.discard()
        assertTrue(folder.root.walk().none { it.isFile })
    }

    @Test
    fun onlyTheDedicatedMicrophoneCanRequestOneStartAndAnUploadRequiresReview() {
        val picker = AttachmentChoice(target())
        val drive = AttachmentChoice(target(Destination.Drive))
        val state = VoiceCaptureState()
        assertFalse(picker.takeVoiceStart())
        assertFalse(picker.advance(AttachmentStep.Choose, AttachmentStep.Voice))
        assertFalse(drive.advance(AttachmentStep.Choose, AttachmentStep.Voice))
        assertThrows(IllegalArgumentException::class.java) {
            AttachmentChoice(target(Destination.Drive), voice = true)
        }
        val chat = AttachmentChoice(target(), voice = true)
        assertEquals(AttachmentStep.Voice, chat.step)
        assertTrue(chat.takeVoiceStart())
        assertFalse(chat.takeVoiceStart())
        assertFalse(chat.advance(AttachmentStep.Voice, AttachmentStep.Send))
        assertFalse(chat.confirm(chat))
        assertEquals(VoicePhase.Idle, state.phase)
        assertNull(state.current)
        assertTrue(chat.advance(AttachmentStep.Voice, AttachmentStep.Review))
        assertTrue(chat.advance(AttachmentStep.Review, AttachmentStep.Voice))
        assertFalse(chat.takeVoiceStart())
        assertNull(state.current)
        assertFalse(chat.confirm(chat))
        assertFalse(chat.confirm(AttachmentChoice(chat.target.copy(version = 9))))
        assertTrue(chat.advance(AttachmentStep.Voice, AttachmentStep.Review))
        assertFalse(chat.confirm(AttachmentChoice(chat.target.copy(path = "/spaces/9/files?room=2"))))
        assertTrue(chat.confirm(chat))
        assertFalse(chat.confirm(chat))
    }

    @Test
    fun changingAnActionCannotReuseAnOlderTapOrOpenAClosedTake() {
        val guard = ComposerGuard()
        assertFalse(guard.blocked)
        guard.block()
        val first = checkNotNull(guard.pending)
        guard.block()
        val second = checkNotNull(guard.pending)
        guard.release(first)
        assertTrue(guard.blocked)
        guard.release(second)
        assertFalse(guard.blocked)
        val stale = AttachmentChoice(target(), voice = true)
        stale.close()
        assertFalse(stale.takeVoiceStart())
        assertFalse(stale.confirm(stale))
    }

    @Test
    fun onlyAConfirmedReplyToTheCurrentMessageClearsItsQuote() {
        val draft = MessageDraft()
        draft.reply = Reply(12, "Mara", "When?")
        val endpoint = target().attachmentPath(voiceFileName, true, draft.mediaReply?.id)
        assertTrue(endpoint.contains("/messages/12/files?room="))
        assertTrue(endpoint.endsWith("&voice=1"))
        draft.confirmReply(12, null)
        assertFalse(draft.canRecord)
        draft.confirmAttachment(12)
        assertNull(draft.reply)
        assertTrue(draft.canRecord)
    }

    @Test
    fun microphoneCanAnswerAQuoteWithoutReplacingAnEditOrPendingTextMessage() {
        val draft = MessageDraft()
        assertTrue(draft.canRecord)
        draft.reply = Reply(12, "Mara", "When?")
        assertTrue(draft.canRecord)
        assertEquals(12L, draft.mediaReply?.id)
        draft.confirmAttachment(11)
        assertEquals(12L, draft.reply?.id)
        draft.text = "After dark"
        assertFalse(draft.canRecord)
        draft.confirmAttachment(12)
        assertNull(draft.mediaReply)
        assertTrue(draft.beginEdit(7, "Old text"))
        assertFalse(draft.canRecord)
        draft.finishEdit(checkNotNull(draft.edit))
        assertEquals(12L, draft.reply?.id)
        assertEquals("After dark", draft.text)
        val pending = checkNotNull(draft.startSend())
        assertFalse(draft.canRecord)
        draft.finishSend(pending, delivered = true)
        assertTrue(draft.canRecord)
    }

    @Test
    fun deniedAndLatePermissionResultsCannotArmAReplacementTake() {
        val state = VoiceCaptureState()
        val denied = requireNotNull(state.request(false))
        assertEquals(VoicePhase.Permission, state.phase)
        assertNull(state.request(true))
        assertFalse(state.prepare(denied))
        state.permission(denied, false)
        assertEquals(VoicePhase.Idle, state.phase)
        assertEquals("Microphone unavailable. Check access and try again.", state.problem)
        val old = requireNotNull(state.request(false))
        state.reset()
        val retry = requireNotNull(state.request(false))
        state.permission(old, true)
        state.permission(denied, true)
        assertFalse(state.prepare(retry))
        state.permission(retry, true)
        assertTrue(state.prepare(retry))
        assertFalse(state.prepare(retry))
        assertFalse(state.started(old) { fail("Stale microphone") })
        state.reset()
    }

    @Test
    fun interruptionReleasesImmediatelyAndIgnoresOldCallbacks() {
        val state = VoiceCaptureState()
        var released = 0
        val old = requireNotNull(state.request(true))
        assertTrue(state.prepare(old))
        assertTrue(state.started(old) { released++ })
        state.update(old, 3_000)
        assertEquals(3_000, state.elapsed)
        state.reset()
        state.reset()
        assertEquals(1, released)
        assertTrue(old.stop.isCancelled)
        assertEquals(VoicePhase.Idle, state.phase)
        assertNull(state.current)
        val next = requireNotNull(state.request(true))
        assertTrue(state.prepare(next))
        assertTrue(state.started(next) { released++ })
        state.finish(old, automatic = true)
        state.update(old, 999_999L)
        assertEquals(0, state.elapsed)
        assertFalse(next.stop.isCompleted)
        state.reset()
        assertEquals(2, released)
    }

    @Test
    fun manualStopAndTheRecorderLimitCanCompleteEachTakeOnlyOnce() = runBlocking {
        for (automatic in listOf(false, true)) {
            val state = VoiceCaptureState()
            val owner = requireNotNull(state.request(true))
            assertTrue(state.prepare(owner))
            assertTrue(state.started(owner) {})
            state.finish(owner, automatic)
            state.finish(owner, !automatic)
            assertEquals(automatic, owner.stop.await())
            assertEquals(VoicePhase.Finishing, state.phase)
            state.reset()
        }
        val state = VoiceCaptureState()
        val owner = requireNotNull(state.request(true))
        assertTrue(state.prepare(owner))
        assertTrue(state.started(owner) {})
        state.update(owner, 590_000)
        assertFalse(owner.stop.isCompleted)
        state.update(owner, 600_100)
        assertEquals(600_000, state.elapsed)
        assertTrue(owner.stop.isCompleted)
        assertEquals(VoicePhase.Finishing, state.phase)
    }

    @Test
    fun aDiscardedTakeCannotDeleteReplaceOrReopenAnotherPrivateFile() {
        val store = AttachmentStore(folder.root)
        val first = store.newTake()
        val second = store.newTake()
        assertNotEquals(first, second)
        assertNotEquals(store.photo.parentFile, first.parentFile)
        store.openTake(second).use { it.write(byteArrayOf(4, 5, 6)) }
        store.discardTake(first)
        assertFalse(first.exists())
        assertThrows(CancellationException::class.java) { store.openTake(first) }
        assertThrows(CancellationException::class.java) { store.recorded(first) }
        val preview = store.recorded(second)
        assertEquals("audio/mp4", preview.mime)
        assertEquals(3L, preview.content.size)
        assertArrayEquals(byteArrayOf(4, 5, 6), preview.content.file.readBytes())
        store.discard()
        assertTrue(folder.root.walk().none { it.isFile })
        assertThrows(CancellationException::class.java) { store.newTake() }
        assertThrows(CancellationException::class.java) { store.recorded(second) }
    }

    @Test
    fun onlyNonemptyMonoAacWithinTenMinutesCanReachReview() {
        assertNull(voiceTakeIssue(1, 600_000_000L, 1, true, 1_000L))
        for (issue in listOf(
            voiceTakeIssue(0, 3_500_000L, 1, true, 4_000L),
            voiceTakeIssue(500, 0, 1, true, 4_000L),
            voiceTakeIssue(500, 3_500_000L, 1, true, 0),
        )) assertEquals("No sound recorded. Try again.", issue)
        for (issue in listOf(
            voiceTakeIssue(500, 600_000_001L, 1, true, 4_000L),
            voiceTakeIssue(500, 3_500_000L, 2, true, 4_000L),
            voiceTakeIssue(500, 3_500_000L, 1, false, 4_000L),
            voiceTakeIssue(500, 3_500_000L, 1, true, attachmentLimit + 1),
        )) assertEquals("Recording failed. Try again.", issue)
    }
}
