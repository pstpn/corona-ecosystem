package org.pstpn.corona

import android.content.ClipData
import android.content.ClipboardManager
import android.os.SystemClock
import androidx.compose.animation.core.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.ParagraphStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.style.TextIndent
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

private const val WordMillis = 205

internal fun transcriptStart(index: Int, words: Int): Int {
    val beat = minOf(88.0, 510.0 / (words - 1).coerceIn(1, 13))
    val tail = minOf(29.0, 550.0 / maxOf(1, words - 13))
    return (54.0 + minOf(index, 13) * beat + maxOf(0, index - 13) * tail).roundToInt()
}

internal fun transcriptDuration(words: Int) = if (words == 0) 0 else transcriptStart(words, words) + WordMillis

internal class TranscriptTiming(text: String) {
    val words: Int = text.indices.count { !text[it].isWhitespace() && (it == 0 || text[it - 1].isWhitespace()) }
    private val group: Int = maxOf(1, (words - 14 + 51) / 52)
    private val runs: Int = minOf(words, 14) + ((words - 14).coerceAtLeast(0) + group - 1) / group
    val ends = IntArray(runs)
    val delays = IntArray(runs)
    val duration = transcriptDuration(words)

    fun initial(appeared: Long, now: Long, motion: Boolean): Float =
        if (motion) (now - appeared).toFloat().coerceIn(0f, duration.toFloat()) else duration.toFloat()

    init {
        var offset = 0
        var word = 0
        for (i in ends.indices) {
            delays[i] = transcriptStart(word, words)
            val limit = minOf(words, word + if (word < 14) 1 else group)
            while (word < limit) {
                while (offset < text.length && text[offset].isWhitespace()) offset++
                while (offset < text.length && !text[offset].isWhitespace()) offset++
                word++
            }
            while (offset < text.length && text[offset].isWhitespace()) offset++
            ends[i] = offset
        }
    }
}

private val sentenceEnd = Regex("""[.!?…][»”"]? +(?=\p{Lu})""")

// Paragraph spans keep the literal transcript intact for selection, copy and TalkBack.
internal fun transcriptParagraphs(original: String) = buildAnnotatedString {
    append(original)
    var start = 0
    fun paragraph(end: Int) {
        if (end > start) addStyle(
            ParagraphStyle(textIndent = TextIndent(firstLine = if (start == 0) 0.sp else 16.sp)),
            start, end,
        )
        start = end
    }
    for (match in sentenceEnd.findAll(original)) {
        val end = match.range.last + 1
        if (end - start >= 140 && original.length - end > 65) paragraph(end)
    }
    if (start > 0) paragraph(original.length)
}

@Composable
internal fun TranscriptResult(result: Transcript.Result, motion: Boolean, ink: Color, accent: Color) {
    val context = LocalContext.current
    val original = result.text
    val text = remember(original) { transcriptParagraphs(original) }
    val timing = remember(original) { TranscriptTiming(original) }
    val reveal = remember(result) {
        Animatable(timing.initial(result.appeared, SystemClock.uptimeMillis(), motion))
    }
    LaunchedEffect(reveal, motion) {
        val remaining = timing.duration - reveal.value.roundToInt()
        if (motion && remaining > 0) reveal.animateTo(timing.duration.toFloat(), tween(remaining, easing = LinearEasing))
        else reveal.snapTo(timing.duration.toFloat())
    }
    val revealing by remember(reveal) { derivedStateOf { reveal.value < timing.duration } }
    var layout by remember(result) { mutableStateOf<TextLayoutResult?>(null) }
    // Clip the completed prefix once and paint only the overlapping fades.
    // No transcript-sized bitmap or scroll container is needed for a long clip.
    val mask = if (!motion || !revealing) Modifier else Modifier.drawWithCache {
        val paragraph = layout
        val paths = if (paragraph == null) emptyList() else timing.ends.mapIndexed { i, end ->
            paragraph.getPathForRange(if (i == 0) 0 else timing.ends[i - 1], end)
        }
        val completed = Path()
        var visible = 0
        onDrawWithContent {
            if (paragraph == null) return@onDrawWithContent
            val elapsed = reveal.value
            while (visible < paths.size && elapsed >= timing.delays[visible] + WordMillis) {
                completed.addPath(paths[visible++])
            }
            if (visible == paths.size) {
                drawContent()
                return@onDrawWithContent
            }
            if (visible > 0) clipPath(completed) { this@onDrawWithContent.drawContent() }
            for (i in visible until paths.size) {
                val t = (elapsed - timing.delays[i]) / WordMillis
                if (t <= 0f) break
                clipPath(paths[i]) { drawText(paragraph, color = ink.copy(alpha = easeOut.transform(t))) }
            }
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
        SelectionContainer {
            Text(
                text, modifier = mask.semantics { liveRegion = LiveRegionMode.Polite },
                onTextLayout = { layout = it },
                color = ink,
                style = MaterialTheme.typography.bodyLarge.copy(fontSize = 17.sp, lineHeight = 26.sp),
            )
        }
        TextButton(
            onClick = {
                context.getSystemService(ClipboardManager::class.java)
                    .setPrimaryClip(ClipData.newPlainText(localCopy("Transcription"), original))
            },
            modifier = Modifier.heightIn(min = 48.dp).graphicsLayer {
                val t = (reveal.value - timing.duration + WordMillis) / WordMillis
                alpha = if (motion) easeOut.transform(t.coerceIn(0f, 1f)) else 1f
            },
            contentPadding = PaddingValues(horizontal = 0.dp),
        ) {
            Icon(painterResource(R.drawable.message_copy), null, Modifier.size(17.dp), tint = accent)
            Spacer(Modifier.width(8.dp))
            Text(localCopy("Copy transcript"), color = accent)
        }
    }
}
