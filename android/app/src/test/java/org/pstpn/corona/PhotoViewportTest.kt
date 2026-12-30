package org.pstpn.corona

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import org.junit.Assert.*
import org.junit.Test

class PhotoViewportTest {
    private val source = Size(1600f, 900f)
    private val portrait = PhotoViewport(Size(360f, 700f), source)

    @Test
    fun zoomKeepsTheTouchedPointAndClampsEmptyBorders() {
        val pose = portrait.transform(PhotoPose(), Offset(90f, 350f), Offset.Zero, 2f)
        val frame = portrait.frame(pose)
        assertEquals(90f, frame.left + frame.width * .25f, .001f)
        assertEquals(350f, frame.center.y, .001f)
        val panned = portrait.transform(pose, Offset.Zero, Offset(9999f, -3000f), 1f)
        assertEquals(0f, portrait.frame(panned).left, .001f)
        assertEquals(350f, portrait.frame(panned).center.y, .001f)
        assertEquals(PhotoPose(), portrait.transform(panned, Offset.Zero, Offset.Zero, .1f))
    }

    @Test
    fun rotationPreservesZoomAndNormalizedPosition() {
        val landscape = PhotoViewport(Size(700f, 360f), source)
        val pose = PhotoPose(4f, Offset(.37f, -.3f))
        val before = portrait.frame(pose)
        val after = landscape.frame(pose)
        assertEquals(
            (before.center.x - 180) / before.width,
            (after.center.x - 350) / after.width,
            .001f,
        )
        assertEquals(4f, after.width / landscape.fit.width, .001f)
        assertEquals(source.width / source.height, after.width / after.height, .001f)
    }

    @Test
    fun aTappedSubjectStaysVisibleWhenLetterboxingChangesAfterRotation() {
        val tap = Offset(180f, 350f - portrait.fit.height / 4f)
        val pose = portrait.transform(PhotoPose(), tap, Offset.Zero, 2.5f)
        val before = portrait.frame(pose)
        assertEquals(350f, before.center.y, .001f)
        val landscape = PhotoViewport(Size(700f, 360f), source)
        val frame = landscape.frame(pose)
        assertEquals(180f, frame.top + frame.height / 4f, .001f)
        assertEquals(pose, portrait.transform(pose, tap, Offset(0f, 30f), 1f))
    }

    @Test
    fun openingMatchesTheThumbnailCropWithoutStretching() {
        val thumbnail = Rect(16f, 210f, 120f, 314f)
        val start = portrait.origin(thumbnail)
        assertEquals(thumbnail.center.x, start.center.x, .001f)
        assertEquals(thumbnail.center.y, start.center.y, .001f)
        assertEquals(thumbnail.height, start.height, .001f)
        assertEquals(source.width / source.height, start.width / start.height, .001f)
        assertTrue(start.width > thumbnail.width)
    }

    @Test
    fun pullRequiresIntentAndCannotCloseWhileZoomedOrReversing() {
        fun dismiss(
            distance: Float,
            speed: Float,
            zoomed: Boolean = false,
            cancelled: Boolean = false,
        ) = dismissesPhoto(distance, speed, 740f, 1f, zoomed, cancelled)
        assertTrue(dismiss(172f, 0f))
        assertTrue(dismiss(42f, 810f))
        assertFalse(dismiss(12f, 1200f))
        assertFalse(dismiss(160f, 0f))
        assertFalse(dismiss(260f, -350f))
        assertFalse(dismiss(260f, 800f, zoomed = true))
        assertFalse(dismiss(260f, 800f, cancelled = true))
        assertFalse(dismissesPhoto(180f, 0f, 1500f, 2f, zoomed = false, cancelled = false))
    }
}
