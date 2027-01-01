package org.pstpn.corona

import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class MessageReactionsTest {
    private val heart = Reaction(1, "❤️")
    private val other = Reaction(2, "❤️")
    private val like = Reaction(1, "👍")

    @Test
    fun sixSymbolsShareTheSamePickerOrderLabelsAndWireValues() {
        val symbols = ReactionSymbol.entries
        assertEquals(listOf("❤️", "👍", "😂", "🔥", "🙌", "✅"), symbols.map { it.wire })
        assertEquals(
            listOf("Heart", "Like", "Laughter", "Fire", "Applause", "Done"),
            symbols.map { it.label },
        )
        assertEquals(6, symbols.map { it.drawable }.toSet().size)
        for (symbol in symbols) assertSame(symbol, ReactionSymbol.forWire(symbol.wire))
        assertSame(ReactionSymbol.Heart, ReactionSymbol.forWire("❤"))
        assertNull(ReactionSymbol.forWire("unknown"))
    }

    @Test
    fun aRepeatedConfirmationCannotToggleTheSelectionOrCountItTwice() {
        val initial = setOf(other, like)
        val chosen = initial.withSelection(heart, true)
        assertSame(chosen, chosen.withSelection(heart, true))
        val marks = chosen.marks(1)
        assertEquals(ReactionMark(2, true), marks[heart.emoji])
        assertEquals(ReactionMark(1, true), marks[like.emoji])
        assertEquals("2", marks[heart.emoji]?.counter(picker = false))
        assertNull(marks[heart.emoji]?.counter(picker = true))
        assertNull(marks[like.emoji]?.counter(picker = false))
        val cleared = chosen.withSelection(heart, false)
        assertSame(cleared, cleared.withSelection(heart, false))
        assertEquals(initial, cleared)
        assertEquals(ReactionMark(1, false), cleared.marks(1)[heart.emoji])
    }

    @Test
    fun oneGestureCannotStartTwoWritesAndANewChannelHasItsOwnState() {
        val history = ChatHistory()
        history.selectRoom(5, 1)
        val first = history.reactions
        val write = checkNotNull(first.begin(7, heart, true))
        assertTrue(write.selected)
        assertTrue(first.busy(7, heart))
        assertNull(first.begin(7, heart, false))
        assertNotNull(first.begin(7, like, true))
        assertNotNull(first.begin(8, heart, true))
        first.finish(write)
        val next = checkNotNull(first.begin(7, heart, false))
        first.finish(write)
        assertTrue(first.busy(7, heart))
        history.selectRoom(5, 2)
        assertNotSame(first, history.reactions)
        assertFalse(history.reactions.busy(7, heart))
        val fresh = checkNotNull(history.reactions.begin(7, heart, true))
        first.finish(next)
        assertTrue(history.reactions.busy(7, heart))
        history.reactions.finish(fresh)
        assertFalse(history.reactions.busy(7, heart))
    }

    @Test
    fun secondTapReversesAnInflightReactionWhileOtherPeopleKeepTheirMark() = runBlocking {
        val changes = ReactionUpdates()
        val theirs = heart.copy(user = 12)
        val server = setOf(theirs)
        val requests = mutableListOf<Boolean>()
        val pending = checkNotNull(changes.begin(7, heart, true))
        val response = CompletableDeferred<Unit>()
        val delivery = launch(start = CoroutineStart.UNDISPATCHED) {
            pending.deliver {
                requests += it
                response.await()
            }
        }
        assertEquals(setOf(theirs, heart), changes.displayed(7, server))
        assertSame(server, changes.displayed(8, server))
        assertNull(changes.begin(7, heart, false))
        assertEquals(server, changes.displayed(7, server + heart))
        assertEquals(listOf(true), requests)
        response.complete(Unit)
        delivery.join()
        assertEquals(listOf(true, false), requests)
        changes.finish(pending)
        assertSame(server, changes.displayed(7, server))
    }

    @Test
    fun threeTapsBeforeOneResponseNeedOnlyOneRequest() = runBlocking {
        val updates = ReactionUpdates()
        val pending = checkNotNull(updates.begin(7, heart, true))
        val requests = mutableListOf<Boolean>()
        pending.deliver {
            requests += it
            assertNull(updates.begin(7, heart, false))
            assertTrue(updates.displayed(7, emptySet()).isEmpty())
            assertNull(updates.begin(7, heart, true))
            assertEquals(setOf(heart), updates.displayed(7, emptySet()))
        }
        assertEquals(listOf(true), requests)
    }

    @Test
    fun failedResponseRemovesOnlyTheLocalPreviewForThatSymbol() = runBlocking {
        val updates = ReactionUpdates()
        val pending = checkNotNull(updates.begin(7, heart, true))
        val other = checkNotNull(updates.begin(7, like, true))
        val failure = runCatching { pending.deliver { throw java.io.IOException() } }
        assertTrue(failure.isFailure)
        updates.finish(pending)
        assertEquals(setOf(like), updates.displayed(7, emptySet()))
        updates.finish(other)
        assertTrue(updates.displayed(7, emptySet()).isEmpty())
    }

    @Test
    fun theWatchAndPostAgreeWithoutAnExtraLookupOrSecondImpulse() = runBlocking {
        val changes = ReactionUpdates()
        val waiting = CompletableDeferred<Set<Reaction>>()
        var requests = 0
        val watch = launch(start = CoroutineStart.UNDISPATCHED) {
            changes.refresh(
                7,
                fetch = {
                    requests++
                    waiting.await()
                },
                latest = { setOf(heart) },
            ) {
                fail("A confirmed selection is already visible")
            }
        }
        val page = changes.revision
        changes.record(7)
        waiting.complete(setOf(heart))
        watch.join()
        assertEquals(1, requests)
        assertTrue(changes.newerThan(7, page))
        assertFalse(changes.newerThan(8, page))
    }

    @Test
    fun burstUpdatesReadOnlyTheNewestStateAfterAnOutstandingLookup() = runBlocking {
        val changes = ReactionUpdates()
        val waiting = CompletableDeferred<Set<Reaction>>()
        val published = mutableListOf<Set<Reaction>>()
        var requests = 0
        val pending = launch(start = CoroutineStart.UNDISPATCHED) {
            changes.refresh(
                7,
                fetch = { if (++requests == 1) waiting.await() else setOf(heart, other) },
                latest = { emptySet() },
            ) {
                published += it
            }
        }
        repeat(15) {
            changes.refresh(7, { error("Extra request") }, { null }) { fail() }
        }
        waiting.complete(setOf(other))
        pending.join()
        assertEquals(2, requests)
        assertEquals(listOf(setOf(heart, other)), published)
    }

    @Test
    fun aFailedOrCancelledLookupDoesNotBlockTheNextUpdate() = runBlocking {
        val changes = ReactionUpdates()
        val failed =
            runCatching { changes.refresh(7, { throw IOException() }, { null }) { fail() } }
        assertTrue(failed.isFailure)
        val pending = launch(start = CoroutineStart.UNDISPATCHED) {
            changes.refresh(7, { awaitCancellation() }, { null }) { fail() }
        }
        pending.cancelAndJoin()
        var received = false
        changes.refresh(7, { setOf(other) }, { null }) { received = it == setOf(other) }
        assertTrue(received)
    }
}
