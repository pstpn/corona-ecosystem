package org.pstpn.corona

import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class WorkspacePlacesTest {
    @Test
    fun rapidVotesPublishOnlyTheLastChoiceAfterTheFirstWriteCompletes() = runBlocking {
        val votes = EventVotes()
        val sent = mutableListOf<String>()
        val first = CompletableDeferred<Unit>()
        val saving =
            launch(start = CoroutineStart.UNDISPATCHED) {
                votes.choose(1, 7, "going") {
                    sent += it
                    first.await()
                }
            }
        for (status in listOf("going", "maybe", "declined", "declined")) {
            votes.choose(1, 7, status) { fail("The first write is still pending") }
        }
        assertEquals("declined", votes.pending(1, 7))
        assertNull(votes.pending(2, 7))
        assertEquals(listOf("going"), sent)
        first.complete(Unit)
        saving.join()
        assertEquals(listOf("going", "declined"), sent)
        assertNull(votes.pending(1, 7))
    }

    @Test
    fun logoutDropsQueuedVotesAndFailedRequestsCanBeRetried() = runBlocking {
        val votes = EventVotes()
        val sent = mutableListOf<String>()
        val first = CompletableDeferred<Unit>()
        val saving =
            launch(start = CoroutineStart.UNDISPATCHED) {
                votes.choose(1, 7, "going") {
                    sent += it
                    first.await()
                }
            }
        votes.choose(1, 7, "maybe") { fail() }
        votes.clear()
        first.complete(Unit)
        saving.join()
        assertEquals(listOf("going"), sent)
        assertTrue(runCatching { votes.choose(1, 7, "declined") { error("offline") } }.isFailure)
        assertNull(votes.pending(1, 7))
        votes.choose(1, 7, "declined") { sent += it }
        assertEquals(listOf("going", "declined"), sent)
    }

    @Test
    fun tappingActiveSectionDoesNotDiscardItsFilterOrCallTarget() {
        val places = WorkspacePlaces()
        val group = places[1]
        group.fileQuery = "moon"
        group.fileFilter = FileFilter.Photos
        group.day = LocalDate.of(2026, 12, 30)
        group.callRoom = 3
        for (tab in listOf(Destination.Drive, Destination.Events, Destination.Calls))
            group.returnToTop(tab)
        assertEquals("moon", group.fileQuery)
        assertEquals(FileFilter.Photos, group.fileFilter)
        assertEquals(LocalDate.of(2026, 12, 30), group.day)
        assertEquals(3L, places[1].callRoom)
        assertEquals(0L, places[2].callRoom)
        places.retain(setOf(2))
        assertEquals(0L, places[1].callRoom)
    }

    @Test
    fun filtersBelongToOneSpaceAndSession() {
        val places = WorkspacePlaces()
        val selected = LocalDate.of(2026, 12, 30)
        places[1].fileQuery = "moon"
        places[1].fileFilter = FileFilter.Photos
        places[1].day = selected
        places[1].past = true
        assertEquals("", places[2].fileQuery)
        assertEquals(FileFilter.All, places[2].fileFilter)
        assertNull(places[2].day)
        places[2].fileQuery = "field"
        assertEquals("moon", places[1].fileQuery)
        assertEquals(FileFilter.Photos, places[1].fileFilter)
        assertEquals(selected, places[1].day)
        places[1].resetFiles()
        assertEquals("", places[1].fileQuery)
        assertEquals(selected, places[1].day)
        places[1].resetEvents()
        assertNull(places[1].day)
        assertFalse(places[1].past)
        assertEquals("", WorkspacePlaces()[2].fileQuery)
        places.retain(setOf(1))
        assertEquals("", places[2].fileQuery)
    }

    @Test
    fun includesSpanningEventsButExcludesAdjacentMidnightsOnAShortDay() {
        val zone = ZoneId.of("Europe/Paris")
        val day = LocalDate.of(2026, 3, 29)
        val first = day.atStartOfDay(zone).toInstant().toEpochMilli()
        val next = day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
        assertEquals(23 * 3600000L, next - first)
        assertTrue(onEventDay(first - 1, first + 1, first, next))
        assertTrue(onEventDay(next - 1, next + 1, first, next))
        assertFalse(onEventDay(first - 1, first, first, next))
        assertFalse(onEventDay(next, next + 1, first, next))
    }
}
