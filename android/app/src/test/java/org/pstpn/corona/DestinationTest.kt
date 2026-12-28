package org.pstpn.corona

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test

class DestinationTest {
    @Test
    fun navigationFollowsLanguageChangesWithoutRestart() {
        val original = Locale.getDefault()
        try {
            Locale.setDefault(Locale.ENGLISH)
            val tabs = Destination.entries
            val english = listOf("Spaces", "Chat", "Drive", "Events", "Calls")
            assertEquals(english, tabs.map { it.title })
            Locale.setDefault(Locale.forLanguageTag("ru-RU"))
            assertEquals(listOf("Группы", "Чат", "Диск", "События", "Звонки"), tabs.map { it.title })
            Locale.setDefault(Locale.ENGLISH)
            assertEquals(english, tabs.map { it.title })
        } finally {
            Locale.setDefault(original)
        }
    }
}
