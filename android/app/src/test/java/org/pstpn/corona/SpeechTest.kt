package org.pstpn.corona

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class SpeechTest {
    private val source =
        "https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models/"

    @Test
    fun onlyVersionedSpeechAssetsCanReachTheNetwork() {
        for (file in listOf("silero_vad.onnx.gz", "tinylid.bin.gz", "en-ru-uk.tzf.gz")) {
            assertTrue(speechResource(source + file))
            assertFalse(speechResource(source + file + "?query=1"))
            assertFalse(speechResource(source.replace("https:", "http:") + file))
            assertFalse(speechResource(source.replace("githubusercontent.com", "example.org") + file))
            assertFalse(speechResource(source + "../" + file))
        }
        assertFalse(speechResource(source))
    }

    @Test
    fun recognizeAudioByMediaTypeAndCommonContainers() {
        assertTrue(audioAttachment("audio/wave", "Voice"))
        assertTrue(audioAttachment("video/mp4", "Meeting.m4A"))
        assertTrue(audioAttachment("video/webm", "Заметка.weba"))
        assertTrue(audioAttachment("application/ogg", "speech.OPUS"))
        assertFalse(audioAttachment("video/mp4", "Meeting.mp4"))
        assertFalse(audioAttachment("video/mp4", "Meeting.mp3"))
        assertFalse(audioAttachment("video/webm", "Meeting.m4a"))
        assertFalse(audioAttachment("VIDEO/MPEG; codecs=x", "Meeting.wav"))
        assertFalse(audioAttachment("image/png", "Meeting.mp3"))
        assertFalse(audioAttachment("text/html", "message.wav.html"))
        assertFalse(audioAttachment("application/octet-stream", "MP3"))
    }

    @Test
    fun refuseImpossibleLengthsBeforeOpeningARequest() = runBlocking {
        val client = Service("https://example.invalid")
        for (size in listOf(0L, -1L, attachmentLimit + 1, Long.MAX_VALUE)) {
            val result = runCatching { client.recording("/spaces/1/files/1", size) }
            assertTrue(result.exceptionOrNull() is IllegalArgumentException)
        }
    }
}
