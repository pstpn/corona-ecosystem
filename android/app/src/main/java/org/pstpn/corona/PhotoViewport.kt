package org.pstpn.corona

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import kotlin.math.max
import kotlin.math.min

// Store the pan in units of the fitted image. Rotation, split screen and
// replacing a thumbnail with the full image all change the pixel bounds.
internal data class PhotoPose(val zoom: Float = 1f, val pan: Offset = Offset.Zero)

internal class PhotoViewport(val size: Size, image: Size) {
    val fit = image * min(size.width / image.width, size.height / image.height)

    fun frame(pose: PhotoPose): Rect {
        val extent = fit * pose.zoom
        val center = size.center + bounded(pose.pan, pose.zoom)
        return Rect(center - extent.center, extent)
    }

    fun transform(pose: PhotoPose, focus: Offset, pan: Offset, scale: Float): PhotoPose {
        val next = (pose.zoom * scale).coerceIn(1f, 6f)
        if (next == 1f) return PhotoPose()
        val cursor = focus - size.center
        val current = bounded(pose.pan, pose.zoom)
        val shifted = cursor + pan + (current - cursor) * (next / pose.zoom)
        val position = Offset(shifted.x / fit.width, shifted.y / fit.height)
        val bounded = bounded(position, next)
        // A portrait display can still show the entire height after zooming.
        // Remember the touched point on that axis even though the image must
        // stay centered until a narrower viewport makes panning possible.
        fun latent(focus: Float, previous: Float, length: Float): Float =
            if (next == pose.zoom) previous
            else (-focus * next / (length * pose.zoom)).coerceIn(-next / 2, next / 2)

        val x =
            if (fit.width * next > size.width) bounded.x / fit.width
            else latent(cursor.x - current.x, pose.pan.x, fit.width)
        val y =
            if (fit.height * next > size.height) bounded.y / fit.height
            else latent(cursor.y - current.y, pose.pan.y, fit.height)
        return PhotoPose(next, Offset(x, y))
    }

    fun origin(thumbnail: Rect): Rect {
        val scale = max(thumbnail.width / fit.width, thumbnail.height / fit.height)
        val extent = fit * scale
        return Rect(thumbnail.center - extent.center, extent)
    }

    private fun bounded(pan: Offset, zoom: Float): Offset {
        val maxX = ((fit.width * zoom - size.width) / 2).coerceAtLeast(0f)
        val maxY = ((fit.height * zoom - size.height) / 2).coerceAtLeast(0f)
        return Offset(
            (pan.x * fit.width).coerceIn(-maxX, maxX),
            (pan.y * fit.height).coerceIn(-maxY, maxY),
        )
    }
}

internal fun dismissesPhoto(
    distance: Float,
    velocity: Float,
    height: Float,
    density: Float,
    zoomed: Boolean,
    cancelled: Boolean,
) =
    !zoomed &&
        !cancelled &&
        height > 0 &&
        commitsDrag(distance, velocity, min(170f * density, height * .32f), density)
