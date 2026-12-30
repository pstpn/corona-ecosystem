package org.pstpn.corona

import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachmentTest {
    @get:Rule val folder = TemporaryFolder()

    @Test
    fun oversizedMetadataIsRejectedBeforeOpeningTheProvider() = runBlocking {
        val store = AttachmentStore(folder.root)
        val failure =
            runCatching {
                store.stage("movie.mp4", attachmentLimit + 1) {
                    error("The provider must not be opened")
                }
            }
        assertTrue(failure.exceptionOrNull() is AttachmentTooLarge)
        assertTrue(folder.root.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun aStreamWithUnknownLengthReadsAtMostOneByteBeyondTheLimit() = runBlocking {
        assertEquals(67_108_864L, attachmentLimit)
        for (size in listOf(attachmentLimit, attachmentLimit * 100)) {
            var read = 0L
            var written = 0L
            val input =
                object : InputStream() {
                    override fun read(): Int = error("Use a bounded buffer")

                    override fun read(data: ByteArray, offset: Int, length: Int): Int {
                        if (read == size) return -1
                        val count = minOf(length.toLong(), size - read).toInt()
                        read += count
                        return count
                    }
                }
            val sink =
                object : OutputStream() {
                    override fun write(byte: Int) = error("Use a bounded buffer")

                    override fun write(data: ByteArray, offset: Int, length: Int) {
                        written += length
                    }
                }
            val result = runCatching { copyAttachment(input, sink) }
            if (size == attachmentLimit) assertEquals(attachmentLimit, result.getOrThrow())
            else assertTrue(result.exceptionOrNull() is AttachmentTooLarge)
            assertEquals(minOf(size, attachmentLimit + 1), read)
            assertEquals(attachmentLimit, written)
        }
    }

    @Test
    fun thePreviewUsesAFrozenCopyAndOnlyTheUniquePhotoCanBeSharedWithTheCamera() = runBlocking {
        val first = AttachmentStore(folder.root)
        val other = AttachmentStore(folder.root)
        first.createPhoto()
        other.createPhoto()
        assertNotEquals(first.photo, other.photo)
        val source = byteArrayOf(1, 2, 3)
        val file = first.stage("snapshot.jpg", -1L) { ByteArrayInputStream(source) }
        source[0] = 9
        assertArrayEquals(byteArrayOf(1, 2, 3), file.file.readBytes())
        assertEquals(3L, file.size)
        assertNotEquals(file.file.parentFile, first.photo.parentFile)
        first.discard()
        assertFalse(file.file.exists())
        assertFalse(first.photo.exists())
        assertThrows(CancellationException::class.java) { first.createPhoto() }
        assertTrue(other.photo.exists())
        other.discard()
    }

    @Test
    fun shortStreamsAndCancellationLeaveNoPartialPreview() = runBlocking {
        val store = AttachmentStore(folder.root)
        for (size in listOf(0, 3)) {
            val partial = runCatching {
                store.stage("file", 10L) { ByteArrayInputStream(ByteArray(size)) }
            }
            assertTrue(partial.exceptionOrNull() is IOException)
        }
        val work =
            launch {
                val job = coroutineContext.job
                store.stage("file", -1) {
                    object : ByteArrayInputStream(ByteArray(256)) {
                        override fun read(data: ByteArray, offset: Int, length: Int): Int {
                            job.cancel()
                            return super.read(data, offset, length)
                        }
                    }
                }
            }
        work.join()
        assertTrue(work.isCancelled)
        assertTrue(folder.root.walk().none { it.isFile })
    }

    @Test
    fun aLatePickerOrDoubleTapCannotConfirmAnotherAttachment() {
        val service = Service("https://example.org")
        val target = UploadTarget(service, Destination.Chat, "/spaces/1/files?room=7", 1)
        val choice = AttachmentChoice(target)
        assertFalse(choice.confirm(choice))
        assertTrue(choice.advance(AttachmentStep.Choose, AttachmentStep.Photos))
        assertFalse(choice.advance(AttachmentStep.Choose, AttachmentStep.Files))
        assertFalse(choice.advance(AttachmentStep.Files, AttachmentStep.Prepare))
        assertTrue(choice.advance(AttachmentStep.Photos, AttachmentStep.Prepare))
        assertTrue(choice.advance(AttachmentStep.Prepare, AttachmentStep.Review))
        assertFalse(choice.confirm(null))
        assertFalse(choice.confirm(AttachmentChoice(target.copy(source = Destination.Drive))))
        assertFalse(choice.confirm(AttachmentChoice(target.copy(version = 3))))
        assertFalse(choice.confirm(AttachmentChoice(target)))
        assertTrue(choice.confirm(choice))
        assertFalse(choice.confirm(choice))
        choice.close()
        assertFalse(choice.advance(AttachmentStep.Send, AttachmentStep.Review))
        assertFalse(choice.confirm(choice))
    }

    @Test
    fun thumbnailDimensionsKeepOrientationAndDoNotUpscale() {
        assertEquals(960 to 540, previewDimensions(3840, 2160))
        assertEquals(540 to 960, previewDimensions(2160, 3840))
        assertEquals(10 to 14, previewDimensions(10, 14))
        assertEquals(960 to 1, previewDimensions(Int.MAX_VALUE, 1))
        assertThrows(IllegalArgumentException::class.java) { previewDimensions(0, 200) }
    }
}
