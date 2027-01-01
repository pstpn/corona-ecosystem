package org.pstpn.corona

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.text.format.Formatter
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.key.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import androidx.core.content.FileProvider
import kotlinx.coroutines.*

internal enum class AttachmentStep {
    Choose,
    Photos,
    Files,
    Voice,
    Permission,
    Camera,
    Prepare,
    Review,
    Send,
    Closed,
}

// Each sheet owns its launchers. A result from a cancelled picker cannot
// advance another choice, even if the user reopens the same room.
internal class AttachmentChoice(
    val target: UploadTarget,
    val voice: Boolean = false,
    val replyId: Long? = null,
) {
    init {
        require(!voice || target.source == Destination.Chat)
    }

    var step by mutableStateOf(if (voice) AttachmentStep.Voice else AttachmentStep.Choose)
        private set
    private var startRequested = voice

    fun takeVoiceStart(): Boolean {
        if (step != AttachmentStep.Voice || !startRequested) return false
        startRequested = false
        return true
    }

    fun advance(from: AttachmentStep, to: AttachmentStep): Boolean {
        if (step != from || step == AttachmentStep.Closed) return false
        if (voice) {
            val legal = when (from) {
                AttachmentStep.Voice, AttachmentStep.Send -> to == AttachmentStep.Review
                AttachmentStep.Review -> to == AttachmentStep.Send || to == AttachmentStep.Voice
                else -> false
            }
            if (!legal) return false
        } else if (to == AttachmentStep.Voice) return false
        step = to
        return true
    }

    fun confirm(current: AttachmentChoice?) =
        current === this && advance(AttachmentStep.Review, AttachmentStep.Send)

    fun close() {
        step = AttachmentStep.Closed
    }
}

private fun Context.revokeCameraAccess(uri: Uri) {
    revokeUriPermission(
        uri,
        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
    )
}

@Composable
internal fun AttachmentSheet(hub: Hub, choice: AttachmentChoice) {
    // Voice is presented inside the conversation's composer instead.
    if (!choice.voice) AttachmentEditor(hub, choice)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AttachmentEditor(hub: Hub, choice: AttachmentChoice, guard: ComposerGuard? = null) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val target = choice.target
    val store = remember(context, choice) { AttachmentStore(context.cacheDir) }
    val voice = remember(choice) { VoiceCaptureState() }
    val media = LocalVoiceNotes.current
    val hasCamera =
        remember(context) {
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
        }
    var photoUri by remember(choice) { mutableStateOf<Uri?>(null) }
    var preview by remember(choice) { mutableStateOf<AttachmentPreview?>(null) }
    var error by remember(choice) { mutableStateOf<String?>(null) }
    var upload by remember(choice) { mutableStateOf<Job?>(null) }
    if (choice.step != AttachmentStep.Choose || target.source != Destination.Chat)
        SideEffect(choice) { focus.clearFocus() }
    DisposableEffect(choice) {
        onDispose {
            voice.reset()
            upload?.cancel()
            if (media.audio.current?.draft === preview?.content && preview != null) media.audio.stop()
            hub.dismissAttachment(choice)
        }
    }
    LaunchedEffect(store) {
        try {
            awaitCancellation()
        } finally {
            withContext(NonCancellable + Dispatchers.IO) {
                photoUri?.let { runCatching { context.revokeCameraAccess(it) } }
                store.discard()
            }
        }
    }

    fun dismiss() {
        voice.reset()
        if (media.audio.current?.draft === preview?.content && preview != null) media.audio.stop()
        upload?.cancel()
        hub.dismissAttachment(choice)
    }

    fun failed(message: String) {
        if (!choice.advance(choice.step, AttachmentStep.Choose)) return
        error = localCopy(message)
    }

    fun receive(source: AttachmentStep, uri: Uri?) {
        if (!hub.matchesAttachment(choice) || !choice.advance(source, AttachmentStep.Prepare))
            return
        if (uri == null) {
            dismiss()
            return
        }
        scope.launch {
            try {
                val local = store.prepare(context, uri, source == AttachmentStep.Camera)
                if (
                    hub.matchesAttachment(choice) &&
                        choice.advance(AttachmentStep.Prepare, AttachmentStep.Review)
                )
                    preview = local
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: AttachmentTooLarge) {
                failed("Choose a file up to 64 MB.")
            } catch (_: Exception) {
                failed("Cannot read the file.")
            }
        }
    }

    val photos =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {
            receive(AttachmentStep.Photos, it)
        }
    val files =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
            receive(AttachmentStep.Files, it)
        }
    val camera =
        rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { success ->
            val uri = photoUri
            uri?.let { context.revokeCameraAccess(it) }
            photoUri = null
            receive(AttachmentStep.Camera, uri.takeIf { success })
        }
    fun capture() {
        if (
            !hub.matchesAttachment(choice) ||
                !choice.advance(AttachmentStep.Permission, AttachmentStep.Camera)
        )
            return
        scope.launch {
            try {
                val uri =
                    withContext(Dispatchers.IO) {
                        store.createPhoto()
                        FileProvider.getUriForFile(
                            context,
                            context.packageName + ".capture",
                            store.photo,
                        )
                    }
                if (!hub.matchesAttachment(choice) || choice.step != AttachmentStep.Camera)
                    return@launch
                photoUri = uri
                camera.launch(uri)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                photoUri?.let { context.revokeCameraAccess(it) }
                photoUri = null
                withContext(Dispatchers.IO) { store.photo.delete() }
                failed("Camera unavailable.")
            }
        }
    }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
            if (choice.step == AttachmentStep.Permission) {
                if (allowed) capture() else failed("Allow camera access to take a photo.")
            }
        }

    fun choose(source: AttachmentStep) {
        if (
            !hub.foreground ||
                !hub.matchesAttachment(choice) ||
                !choice.advance(AttachmentStep.Choose, source)
        )
            return
        error = null
        try {
            when (source) {
                AttachmentStep.Photos ->
                    photos.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)
                    )
                AttachmentStep.Files -> files.launch(arrayOf("*/*"))
                AttachmentStep.Permission -> permission.launch(Manifest.permission.CAMERA)
                else -> Unit
            }
        } catch (_: RuntimeException) {
            failed(
                if (source == AttachmentStep.Permission) "Camera unavailable."
                else "Cannot read the file."
            )
        }
    }

    fun send(file: PreparedFile) {
        if (
            !hub.foreground ||
                !hub.online ||
                hub.busy ||
                preview?.content !== file ||
                file.voice && (target.source != Destination.Chat || hub.callTarget != null || hub.alerts.incoming != null) ||
                !hub.matchesAttachment(choice) ||
                !choice.confirm(hub.attachment)
        )
            return
        if (media.audio.current?.draft === file) media.audio.stop()
        error = null
        upload = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                target.send(file, choice.replyId)
                if (hub.matchesAttachment(choice)) hub.history.draft.confirmAttachment(choice.replyId)
                hub.dismissAttachment(choice)
                if (hub.service === target.service) hub.run { hub.reload() }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (!hub.matchesAttachment(choice)) return@launch
                if (failure is ServiceError && failure.code == 401) hub.issue(failure)
                else {
                    choice.advance(AttachmentStep.Send, AttachmentStep.Review)
                    error =
                        (failure as? ServiceError)?.message
                            ?: localCopy("The upload was interrupted.")
                }
            }
        }
    }

    fun recordAgain(file: PreparedFile) {
        if (!file.voice || preview?.content !== file || !hub.foreground || !hub.matchesAttachment(choice) ||
            !choice.advance(AttachmentStep.Review, AttachmentStep.Voice)) return
        media.stopPlayback()
        voice.reset()
        preview = null
        error = null
        scope.launch(Dispatchers.IO) { store.discardTake(file.file) }
    }

    if (choice.voice) {
        checkNotNull(guard)
        BackHandler(onBack = ::dismiss)
        val take = preview?.content
        if (take == null) {
            VoiceCapturePane(hub, choice, store, voice, guard, ::dismiss) { recording ->
                if (!hub.foreground || hub.callTarget != null || hub.alerts.incoming != null ||
                    !hub.matchesAttachment(choice) ||
                    !choice.advance(AttachmentStep.Voice, AttachmentStep.Review)) false
                else {
                    guard.block()
                    preview = recording
                    true
                }
            }
        } else {
            val reviewing = choice.step == AttachmentStep.Review
            val ready = reviewing && hub.foreground && hub.online && !hub.busy &&
                hub.callTarget == null && hub.alerts.incoming == null && !guard.blocked
            Column(Modifier.fillMaxWidth()) {
                val status = error ?: if (!hub.online) localCopy("Connection lost") else null
                if (status != null)
                    Text(
                        status, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = Rose, style = MaterialTheme.typography.bodySmall,
                    )
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    DiscardVoice(::dismiss)
                    Box(Modifier.weight(1f)) {
                        RecordingPreview(hub, take, reviewing) { recordAgain(take) }
                    }
                    key(ready) {
                        ComposerButton(if (reviewing) "Send" else "Sending…", ready, onClick = {
                            if (!guard.blocked) {
                                guard.block()
                                send(take)
                            }
                        }) { tint ->
                            if (reviewing)
                                Icon(Icons.AutoMirrored.Outlined.Send, null, Modifier.size(21.dp), tint)
                            else CircularProgressIndicator(Modifier.size(20.dp), color = tint, strokeWidth = 2.dp)
                        }
                    }
                }
            }
        }
        return
    }

    // Keep launchers alive while the system picker owns the foreground.
    // Only the source strip is anchored. Review still requires confirmation.
    val anchor = LocalAttachmentAnchor.current.bounds
    if (target.source == Destination.Chat && anchor != null) {
        when (choice.step) {
            AttachmentStep.Choose -> {
                BackHandler(onBack = ::dismiss)
                AttachmentPopup(anchor, hasCamera, error, ::choose) {
                    if (choice.step == AttachmentStep.Choose) dismiss()
                }
                return
            }
            AttachmentStep.Photos, AttachmentStep.Files, AttachmentStep.Permission, AttachmentStep.Camera -> return
            else -> Unit
        }
    }

    val modal =
        rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        )
    ModalBottomSheet(
        onDismissRequest = ::dismiss,
        sheetState = modal,
        containerColor = ColorSheet,
        modifier = Modifier.onPreviewKeyEvent {
            if (it.key == Key.Escape && it.type == KeyEventType.KeyDown) {
                dismiss()
                true
            } else false
        },
    ) {
        val selected = preview
        val sending = choice.step == AttachmentStep.Send
        val drive = target.source == Destination.Drive
        val room = if (drive) hub.rooms.firstOrNull() else hub.room
        val recipient =
            if (hub.direct) hub.space.name else hub.space.name + " · #" + room?.name.orEmpty()
        val motion = hub.foreground && interactionMotion()
        val travel = with(LocalDensity.current) { 18.dp.roundToPx() }
        Column(
            Modifier.fillMaxWidth()
                .padding(horizontal = CoronaStyle.inset)
                .padding(bottom = CoronaStyle.inset),
            verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
        ) {
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
            ) {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = CoronaStyle.minimumTarget),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        recipient,
                        Modifier.weight(1f).semantics { heading() },
                        style = MaterialTheme.typography.titleMedium,
                    )
                    if (selected == null) CloseSheet(::dismiss)
                }
                AnimatedContent(
                    targetState = selected,
                    transitionSpec = {
                        if (!motion)
                            (EnterTransition.None togetherWith ExitTransition.None).using(null)
                        else {
                            val reveal =
                                fadeIn(tween(AttachmentMillis, easing = entryEase), initialAlpha = .28f) +
                                    scaleIn(tween(AttachmentMillis, easing = entryEase), initialScale = .93f) +
                                    slideInVertically(tween(AttachmentMillis, easing = entryEase)) { travel }
                            (reveal togetherWith fadeOut(tween(CoronaStyle.response))).using(
                                SizeTransform { _, _ ->
                                    tween(CoronaStyle.transition, easing = chatEase)
                                }
                            )
                        }
                    },
                    label = "Attachment preview",
                ) { file ->
                    if (file != null)
                        Column(verticalArrangement = Arrangement.spacedBy(CoronaStyle.compact)) {
                            if (audioAttachment(file.mime, file.content.name)) {
                                RecordingPreview(hub, file.content, choice.step == AttachmentStep.Review)
                            } else if (videoAttachment(file.mime, file.content.name)) {
                                Text(
                                    file.content.name, maxLines = 2,
                                    style = MaterialTheme.typography.titleSmall, overflow = TextOverflow.MiddleEllipsis,
                                )
                                InlineVideo(hub, draft = file)
                            } else AttachmentDetails(file)
                        }
                    else
                        AttachmentSources(
                            hasCamera,
                            enabled = choice.step == AttachmentStep.Choose,
                            choose = ::choose,
                        )
                }
                if (choice.step == AttachmentStep.Prepare || sending)
                    LinearProgressIndicator(
                        Modifier.fillMaxWidth().semantics {
                            contentDescription = localCopy("Loading…")
                        }
                    )
                val status = error ?: if (!hub.online) localCopy("Connection lost") else null
                if (status != null)
                    Text(
                        status,
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = Rose,
                    )
            }
            if (selected != null)
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(CoronaStyle.compact),
                ) {
                    TextButton(
                        onClick = ::dismiss,
                        modifier = Modifier.weight(1f).heightIn(min = CoronaStyle.minimumTarget),
                    ) {
                        Text(localCopy("Cancel"))
                    }
                    Button(
                        onClick = { send(selected.content) },
                        enabled = hub.online && !hub.busy && !sending,
                        contentPadding = PaddingValues(horizontal = CoronaStyle.compact),
                        shape = RoundedCornerShape(CoronaStyle.radius),
                        modifier = Modifier.weight(1.3f).heightIn(min = CoronaStyle.minimumTarget)
                            .pressRays(Coal, hub.online && !hub.busy && !sending),
                    ) {
                        Text(if (drive) localCopy("Upload") else localCopy("Send"))
                    }
                }
        }
    }
}

internal class AttachmentAnchor {
    var bounds by mutableStateOf<Rect?>(null)
}

internal val LocalAttachmentAnchor = staticCompositionLocalOf { AttachmentAnchor() }

internal fun attachmentLocation(
    button: Rect,
    window: IntSize,
    popup: IntSize,
    gap: Int,
    direction: LayoutDirection,
): IntOffset {
    val left = if (direction == LayoutDirection.Ltr) button.left.toInt() else button.right.toInt() - popup.width
    val above = button.top.toInt() - gap - popup.height
    val top = if (above >= gap) above else button.bottom.toInt() + gap
    fun fit(value: Int, available: Int): Int {
        val room = available.coerceAtLeast(0)
        val margin = minOf(gap, room / 2)
        return value.coerceIn(margin, room - margin)
    }
    return IntOffset(fit(left, window.width - popup.width), fit(top, window.height - popup.height))
}

@Composable
private fun AttachmentPopup(
    anchor: Rect,
    camera: Boolean,
    error: String?,
    choose: (AttachmentStep) -> Unit,
    dismiss: () -> Unit,
) {
    val density = LocalDensity.current
    val gap = with(density) { 8.dp.roundToPx() }
    val width = with(density) { LocalWindowInfo.current.containerSize.width.toDp() }
    val position = remember(anchor, gap) {
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize,
            ) = attachmentLocation(anchor, windowSize, popupContentSize, gap, layoutDirection)
        }
    }
    Popup(
        popupPositionProvider = position,
        onDismissRequest = dismiss,
        properties = PopupProperties(focusable = LocalInputModeManager.current.inputMode == InputMode.Keyboard),
    ) {
        Column(
            Modifier.width((width - 32.dp).coerceIn(48.dp, 420.dp))
                .background(Color(0xFF1A1E27), RoundedCornerShape(18.dp))
                .onPreviewKeyEvent {
                    if (it.key == Key.Escape && it.type == KeyEventType.KeyDown) {
                        dismiss()
                        true
                    } else false
                }
                .semantics { paneTitle = localCopy("Attach file") },
        ) {
            AttachmentSources(camera, enabled = true, choose = choose)
            if (error != null) Text(
                error, Modifier.padding(12.dp).semantics { liveRegion = LiveRegionMode.Polite }, color = Rose,
            )
        }
    }
}

internal fun attachmentTilesFit(width: Float, label: Float, count: Int, fontScale: Float): Boolean {
    if (count !in 2..4 || fontScale > 1.3f) return false
    val inset = CoronaStyle.compact.value
    val tile = (width - inset * (count - 1)) / count
    return tile >= maxOf(2f * CoronaStyle.minimumTarget.value, label + 2f * inset)
}

@Composable
private fun AttachmentSources(
    camera: Boolean,
    enabled: Boolean,
    choose: (AttachmentStep) -> Unit,
) {
    val sources = buildList {
        add(AttachmentStep.Photos to localCopy("Photos"))
        add(AttachmentStep.Files to localCopy("Files"))
        if (camera) add(AttachmentStep.Permission to localCopy("Camera"))
    }
    val typography = MaterialTheme.typography.labelLarge
    val measure = rememberTextMeasurer()
    val density = LocalDensity.current
    val widest =
        remember(measure, typography, sources, density) {
            val pixels =
                sources.maxOf { (_, label) ->
                    measure.measure(label, style = typography, softWrap = false).size.width
                }
            with(density) { pixels.toDp().value }
        }
    val motion = interactionMotion()
    val entrance = remember { Animatable(if (motion) 0f else 1f) }
    LaunchedEffect(motion) {
        if (!motion) entrance.snapTo(1f)
        else if (entrance.value < 1f) entrance.animateTo(1f, tween(AttachmentMillis, easing = entryEase))
    }
    BoxWithConstraints(
        Modifier.fillMaxWidth().graphicsLayer {
            val remaining = 1f - entrance.value
            translationY = 9.dp.toPx() * remaining
            scaleX = 1f - .07f * remaining
            scaleY = scaleX
            alpha = 1f - .72f * remaining
        }.background(Color(0xFF1A1E27), RoundedCornerShape(18.dp)).padding(6.dp),
    ) {
        val fit = attachmentTilesFit(maxWidth.value, widest + 31f, sources.size, density.fontScale)
        val width = (maxWidth - 4.dp * (sources.size - 1)) / sources.size
        val fitsTargets = width >= CoronaStyle.minimumTarget
        Row(
            if (fitsTargets) Modifier.fillMaxWidth() else Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            for ((source, label) in sources) {
                val name = if (source == AttachmentStep.Photos) localCopy("Photos and videos") else label
                val tile =
                    (if (fitsTargets) Modifier.weight(1f) else Modifier)
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .clickable(enabled = enabled, role = Role.Button) { choose(source) }
                        .semantics { contentDescription = name }
                if (fit)
                    Row(
                        tile.padding(horizontal = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SourceIcon(source)
                        Text(label, Modifier.clearAndSetSemantics {}, style = typography, color = Snow, maxLines = 1)
                    }
                else
                    Column(
                        tile.padding(vertical = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
                    ) {
                        SourceIcon(source)
                        if (width >= widest.dp + 4.dp)
                            Text(label, Modifier.clearAndSetSemantics {}, style = typography, color = Snow, maxLines = 1)
                    }
            }
        }
    }
}

@Composable
private fun SourceIcon(source: AttachmentStep) {
    when (source) {
        AttachmentStep.Photos -> {
            val tint = remember { ColorFilter.tint(Sky) }
            Box(Modifier.graphicsLayer { colorFilter = tint }) { FileSymbol(true) }
        }
        AttachmentStep.Files -> FileSymbol(false)
        AttachmentStep.Permission ->
            Icon(painterResource(R.drawable.attachment_camera), null, tint = Iris)
        else -> Unit
    }
}

@Composable
private fun RecordingPreview(hub: Hub, file: PreparedFile, reviewing: Boolean, retake: (() -> Unit)? = null) {
    val audio = LocalVoiceNotes.current.audio
    val track = audio.current?.takeIf { it.draft === file }
    val active = reviewing && hub.foreground && hub.callTarget == null && hub.alerts.incoming == null
    DisposableEffect(audio, file, active) {
        if (active) audio.preview(file)
        onDispose { if (audio.current?.draft === file) audio.stop() }
    }
    val style = recordingStyle(file.voice)
    val title = if (file.voice) localCopy("Voice message") else file.name
    Column(
        Modifier.fillMaxWidth().clip(style.shape).background(style.surface)
            .clickable(enabled = active, role = Role.Button, onClickLabel = track.playLabel()) {
                audio.toggle(file)
            }
            .semantics { contentDescription = track.playLabel() + " · " + title },
    ) {
        RecordingRow(
            file, title, file.size, audio, track,
            preview = file.audio, style = style, enabled = active,
            menuActions = { close ->
                if (retake != null)
                    DropdownMenuItem(
                        text = { Text(localCopy("Record again")) },
                        onClick = { close(); retake() },
                    )
            },
        )
    }
}

@Composable
private fun AttachmentDetails(preview: AttachmentPreview) {
    val context = LocalContext.current
    val screen = LocalWindowInfo.current.containerSize
    val short = with(LocalDensity.current) { screen.height.toDp() < 500.dp }
    val content = preview.content
    val details: @Composable () -> Unit = {
        Text(content.name, maxLines = 3, overflow = TextOverflow.Ellipsis)
        Text(Formatter.formatShortFileSize(context, content.size), color = Quiet)
    }
    val thumbnail = preview.thumbnail
    if (thumbnail == null || short) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        ) {
            if (thumbnail == null) FileSymbol(false)
            else Image(thumbnail, null, Modifier.size(80.dp), contentScale = ContentScale.Fit)
            Column(Modifier.weight(1f)) { details() }
        }
    } else {
        Image(
            thumbnail,
            null,
            Modifier.fillMaxWidth()
                .heightIn(max = 280.dp)
                .clip(RoundedCornerShape(CoronaStyle.radius)),
            contentScale = ContentScale.Fit,
        )
        details()
    }
}
