package org.pstpn.corona

import android.animation.ValueAnimator
import android.graphics.Typeface
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.*
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import org.pstpn.corona.SpeechEngine.Operation

private val SunInk = Color(0xFF271005)
private val SunButton = Color(0xFF291108)
private val SunPaper = Color(0xFFFFF3DF)
private val SunFill = Color(0xFF713312)

// On an RTL device the English fallback still needs LTR punctuation.
@Composable
private fun speechTextStyle() = LocalTextStyle.current.copy(textDirection = TextDirection.Content)

private class SpeechPack(private val engine: SpeechEngine) {
    var pending by mutableStateOf<Operation?>(null)
        private set
    var installed by mutableStateOf(false)
        private set
    var percent by mutableIntStateOf(0)
        private set
    var problem by mutableStateOf<String?>(null)
        private set

    fun cancel() {
        engine.cancel()
        pending = null
    }

    fun run(action: Operation) {
        if (pending != null) return
        pending = action
        percent = 0
        problem = null
        engine.run(action) { status ->
            when (status.type) {
                "download" -> percent = status.percent
                "installed", "cleared", "missing" -> {
                    installed = status.type == "installed"
                    pending = null
                }
                "error" -> {
                    problem = when {
                        action == Operation.FORGET -> localCopy("Couldn’t remove the speech pack.")
                        status.code == "engine" -> localCopy("Please try again.")
                        else -> Transcript.Problem(status.code).message
                    }
                    pending = null
                }
            }
        }
    }
}

@Composable
internal fun SpeechPreferences(
    hub: Hub,
    dismiss: () -> Unit,
    engine: SpeechEngine? = null,
    onInstalled: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val speech = remember(context, scope, engine) { engine ?: SpeechEngine(context, scope) }
    val pack = remember(speech) { SpeechPack(speech) }
    val russian = LocalLocale.current.language == "ru"
    val example = remember(context, hub, russian) { SpeechExample(context, hub, russian) }
    val fromChat = onInstalled != null
    val reduced = remember(hub.foreground) { !ValueAnimator.areAnimatorsEnabled() }
    var info by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    val resume = fromChat && pack.installed
    val position = remember { Animatable(if (reduced) 1f else 0f) }
    val close by rememberUpdatedState(dismiss)
    val installed by rememberUpdatedState(onInstalled)

    DisposableEffect(speech, engine) {
        if (engine == null) pack.run(Operation.STATUS)
        onDispose {
            // Chat owns its engine. It may already be reading the requested recording.
            if (engine == null) speech.close()
        }
    }
    DisposableEffect(example) { onDispose { example.stop() } }
    val audible = example.allowed && !info && !confirm && !leaving && !resume
    SideEffect(example, audible) { if (!audible) example.stop() }
    if (example.playing) LaunchedEffect(example) { example.track() }

    fun back() {
        if (leaving) return
        leaving = true
        pack.cancel()
        example.stop()
    }

    LaunchedEffect(leaving, resume, reduced, hub.foreground) {
        if (!hub.foreground) return@LaunchedEffect
        if (!leaving && !resume) {
            if (reduced) position.snapTo(1f)
            else position.animateTo(1f, tween(338, easing = CubicBezierEasing(.16f, .88f, .25f, 1f)))
        } else {
            if (resume && !leaving && !reduced) delay(260)
            if (!reduced) position.animateTo(0f, tween(211, easing = CubicBezierEasing(.38f, .02f, .43f, .98f)))
            if (resume && !leaving) installed?.invoke() else close()
        }
    }

    Dialog(
        onDismissRequest = ::back,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        val direction = if (LocalLayoutDirection.current == LayoutDirection.Ltr) 1f else -1f
        SideEffect(window) {
            if (window != null) {
                window.setDimAmount(0f)
                val bars = WindowCompat.getInsetsController(window, window.decorView)
                bars.isAppearanceLightStatusBars = true
                bars.isAppearanceLightNavigationBars = true
            }
        }
        CompositionLocalProvider(LocalContentColor provides SunInk) {
            Column(
                Modifier.fillMaxSize()
                    .onPreviewKeyEvent {
                        if (it.key == Key.Escape && it.type == KeyEventType.KeyDown) {
                            back()
                            true
                        } else false
                    }
                    .graphicsLayer {
                        translationX = (1f - position.value) * size.width * direction
                    }
                    .speechSunrise()
                    .interactiveWhen(!leaving && !resume)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical))
                    .semantics { paneTitle = localCopy("Transcription") },
            ) {
                Row(
                    Modifier.fillMaxWidth()
                        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                        .padding(horizontal = 12.dp).padding(top = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        Modifier.weight(1f, fill = false).heightIn(min = 48.dp)
                            .clip(CircleShape).clickable(role = Role.Button, onClick = ::back)
                            .padding(end = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, null)
                        Text(localCopy(if (fromChat) "Open chat" else "Account"), fontSize = 16.sp)
                    }
                    IconButton(onClick = { info = true }) {
                        Icon(Icons.Outlined.Info, localCopy("About transcription"), Modifier.size(22.dp))
                    }
                }
                SpeechStory(
                    pack, example, audible, reduced,
                    animate = hub.foreground && !info && !confirm && !leaving,
                    onAction = {
                        if (!leaving && !resume) {
                            example.stop()
                            when {
                                pack.pending == Operation.INSTALL -> pack.cancel()
                                pack.installed -> back()
                                else -> pack.run(Operation.INSTALL)
                            }
                        }
                    },
                )
            }
        }
        if (info && !resume) SpeechInfo(
            installed = pack.installed,
            dismiss = { info = false },
            remove = { info = false; confirm = true },
        )
        if (confirm) AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(localCopy("Remove the speech pack from this device?"), style = speechTextStyle()) },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text(localCopy("Cancel")) } },
            confirmButton = {
                TextButton(onClick = { confirm = false; pack.run(Operation.FORGET) }) {
                    Text(localCopy("Remove"), color = Rose)
                }
            },
        )
    }
}

@Composable
private fun SpeechInfo(installed: Boolean, dismiss: () -> Unit, remove: () -> Unit) {
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(localCopy("About transcription")) },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                ProvideTextStyle(speechTextStyle()) {
                    Text(localCopy("Recognition runs on this device."))
                    Text(localCopy("Russian, English and Ukrainian."))
                    Text(localCopy("Speech pack") + " · " + localCopy("39 MB"), fontWeight = FontWeight.Bold)
                    Text(localCopy("Only the language pack downloads from GitHub."))
                    if (installed) Text(localCopy("The pack is on this device."))
                }
            }
        },
        confirmButton = { TextButton(onClick = dismiss) { Text(localCopy("Close")) } },
        dismissButton = {
            if (installed) TextButton(onClick = remove) {
                Text(localCopy("Remove speech pack"), color = Rose)
            }
        },
    )
}

@Composable
private fun SpeechStory(
    pack: SpeechPack,
    example: SpeechExample,
    audible: Boolean,
    reduced: Boolean,
    animate: Boolean,
    onAction: () -> Unit,
) {
    val context = LocalContext.current
    val manrope = remember(context) {
        FontFamily(
            Typeface.Builder(context.assets, "Manrope.ttf")
                .setFontVariationSettings("'wght' 740").setWeight(740).build()
        )
    }
    val italic = remember(context) {
        FontFamily(
            Typeface.Builder(context.assets, "PlayfairDisplay-Italic.ttf")
                .setFontVariationSettings("'wght' 600").setWeight(600).setItalic(true).build()
        )
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // Navigation and controls avoid side cutouts. The artwork bleeds
        // all the way to the display edge in either landscape orientation.
        val direction = LocalLayoutDirection.current
        val insets = WindowInsets.safeDrawing.asPaddingValues()
        val start = insets.calculateStartPadding(direction)
        val end = insets.calculateEndPadding(direction)
        val safeWidth = (maxWidth - start - end).coerceAtLeast(0.dp)
        val horizontal = safeWidth >= 500.dp && safeWidth > maxHeight * 1.16f
        val short = maxHeight < 580.dp
        val controls = minOf(530.dp, safeWidth * if (horizontal) .44f else .875f)
        val height = maxHeight
        val nominal = if (horizontal) {
            minOf(safeWidth * .075f, height * .16f).coerceIn(34.dp, 80.dp)
        } else {
            minOf(safeWidth * .19f, (height + 54.dp) * .10f).coerceIn(42.dp, 96.dp)
        }
        // Keep the display heading on two lines. Controls and sample scale
        // independently and can wrap and scroll at large accessibility sizes.
        val fitting = with(LocalDensity.current) { (controls / 4.12f).toSp() }
        val display = minOf(nominal.value, fitting.value).sp
        val words = (safeWidth.value * if (horizontal) .024f else .051f).coerceIn(18f, 21f).sp
        Layout(
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
            content = {
                Text(
                    buildAnnotatedString {
                        append(localCopy("Voice"))
                        append('\n')
                        withStyle(SpanStyle(fontFamily = italic, fontSize = display * 1.075f, letterSpacing = (-.04).em)) {
                            append(localCopy("to text"))
                        }
                    },
                    modifier = Modifier.semantics { heading() },
                    color = SunInk,
                    fontSize = display,
                    fontFamily = manrope,
                    lineHeight = display * 1.05f,
                    letterSpacing = (-.047).em,
                )
                SpeechSilk(Modifier, horizontal, animate, reduced, example::level)
                ExampleRow(example, audible, words, manrope)
                PackActions(pack, example, manrope, onAction)
            },
        ) { items, bounds ->
            val w = bounds.maxWidth
            val h = height.roundToPx()
            val width = controls.roundToPx()
            val controlBounds = Constraints.fixedWidth(width)
            val title = items[0].measure(controlBounds)
            val sample = items[2].measure(controlBounds)
            val actions = items[3].measure(controlBounds)
            val top = if (short) 6.dp.roundToPx() else (h * .025f).roundToInt()
            val bottom = (if (short) 12.dp else 24.dp).roundToPx()
            val gap = if (short) 16.dp.roundToPx() else (h * .054f).roundToInt()
            val free = h - top - title.height - sample.height - gap - actions.height - bottom
            val between = maxOf(free, (if (horizontal) 8.dp else 120.dp).roundToPx())
            val total = h + between - free
            val x = start.roundToPx() + if (horizontal) (safeWidth * .52f).roundToPx()
                else (safeWidth.roundToPx() - width) / 2
            val art = if (horizontal) {
                items[1].measure(Constraints.fixed(x, total))
            } else {
                items[1].measure(Constraints.fixed(w, between))
            }
            val titleY = top + if (horizontal) (between * .4f).roundToInt() else 0
            layout(w, total) {
                title.placeRelative(x, titleY)
                art.placeRelative(0, if (horizontal) 0 else top + title.height)
                sample.placeRelative(x, top + title.height + between)
                actions.placeRelative(x, total - bottom - actions.height)
            }
        }
    }
}

@Composable
private fun ExampleRow(example: SpeechExample, enabled: Boolean, fontSize: TextUnit, family: FontFamily) {
    val playing = example.playing
    val label = localCopy(if (playing) "Pause example" else "Play example")
    val feedback = rememberPlaybackFeedback(example, playing, enabled && !example.failed)
    Row(
        Modifier.heightIn(min = 60.dp)
            .clip(RoundedCornerShape(28.dp))
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label, onClick = example::toggle)
            .then(if (enabled) Modifier.playbackPress(feedback) else Modifier)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Box(
            Modifier.size(48.dp)
                .background(Color(0xFFFFECD5), CircleShape)
                .drawWithCache {
                    val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round)
                    onDrawBehind {
                        if (example.progress > 0) drawArc(
                            SunInk, -90f, example.progress * 360f, false,
                            topLeft = Offset(stroke.width, stroke.width),
                            size = Size(size.width - stroke.width * 2, size.height - stroke.width * 2),
                            style = stroke,
                        )
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            PlaybackGlyph(feedback, SunInk)
        }
        Text(
            localCopy("Meet me at seven?"),
            style = speechTextStyle(),
            color = SunInk,
            fontFamily = family,
            fontSize = fontSize,
            lineHeight = fontSize * 1.25f,
            letterSpacing = (-.025).em,
        )
    }
}

@Composable
private fun PackActions(
    pack: SpeechPack,
    example: SpeechExample,
    family: FontFamily,
    onAction: () -> Unit,
) {
    val pending = pack.pending
    val downloading = pending == Operation.INSTALL
    val busy = pending != null && !downloading
    val installed = pack.installed
    val error = pack.problem ?: if (example.failed) localCopy("Couldn’t load the recording.") else null
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (error != null) Text(
            error,
            style = speechTextStyle(),
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = SunInk,
            textAlign = TextAlign.Center,
        )
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp)
                .clip(RoundedCornerShape(30.dp))
                .background(SunButton)
                .drawBehind {
                    if (downloading) {
                        val width = size.width * pack.percent / 100f
                        val left = if (layoutDirection == LayoutDirection.Rtl) size.width - width else 0f
                        drawRect(SunFill, Offset(left, 0f), Size(width, size.height))
                    }
                }
                .clickable(enabled = !busy, role = Role.Button, onClick = onAction)
                .semantics {
                    if (busy) contentDescription = localCopy("Loading…")
                    else if (downloading) stateDescription = localCopy("Downloading speech pack…") + " " + pack.percent + "%"
                    else if (installed) stateDescription = localCopy("You can read voice messages now.")
                }
                .padding(horizontal = 14.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            when {
                busy -> CircularProgressIndicator(Modifier.size(22.dp), color = SunPaper, strokeWidth = 2.dp)
                installed -> Icon(Icons.Outlined.Check, null, Modifier.size(21.dp), tint = SunPaper)
                downloading -> Icon(Icons.Outlined.Close, null, Modifier.size(21.dp), tint = SunPaper)
                else -> DownloadGlyph()
            }
            if (!busy) Text(
                when {
                    downloading -> localCopy("Cancel download") + " · " + pack.percent + "%"
                    installed -> localCopy("Done")
                    else -> localCopy("Download pack · 39 MB")
                },
                style = speechTextStyle(),
                color = SunPaper,
                textAlign = TextAlign.Center,
                fontFamily = family,
                fontSize = 17.sp,
                lineHeight = 22.sp,
                letterSpacing = (-.025).em,
            )
        }
    }
}

@Composable
private fun DownloadGlyph() {
    Spacer(
        Modifier.size(21.dp).drawWithCache {
            val k = size.width / 24f
            val stroke = Stroke(1.75f * k, cap = StrokeCap.Round, join = StrokeJoin.Round)
            val path = Path().apply {
                moveTo(12 * k, 3 * k)
                lineTo(12 * k, 15 * k)
                moveTo(7 * k, 10 * k)
                lineTo(12 * k, 15 * k)
                lineTo(17 * k, 10 * k)
                moveTo(4 * k, 16.5f * k)
                quadraticTo(4 * k, 20 * k, 6.5f * k, 20 * k)
                lineTo(17.5f * k, 20 * k)
                quadraticTo(20 * k, 20 * k, 20 * k, 16.5f * k)
            }
            onDrawBehind { drawPath(path, SunPaper, style = stroke) }
        }
    )
}
