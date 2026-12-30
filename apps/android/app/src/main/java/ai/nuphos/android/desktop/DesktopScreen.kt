package ai.nuphos.android.desktop

import ai.nuphos.android.ui.components.NuphosDisc
import androidx.compose.foundation.layout.padding
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosSpinner
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.BackHand
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.WebAsset
import kotlin.math.roundToInt
import android.graphics.Bitmap
import android.view.Surface
import android.view.TextureView
import android.graphics.SurfaceTexture
import androidx.compose.foundation.Image
import androidx.compose.foundation.focusable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.clickable
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.foundation.text.input.TextFieldState
import kotlinx.coroutines.flow.first
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAuthSession
import kotlinx.coroutines.*
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R

@Composable
private fun DesktopScreen(chat: ChatSession, store: AgentStore, embedded: Boolean, onClose: () -> Unit) {
    DesktopScreen(chat.teamId, chat.sessionId, store, runtimeTarget = false, eligible = { chat.canOpenDesktop }, onClose = onClose, embedded = embedded)
}

/** The viewer stays in one composition slot when the width changes, so its relay stays connected. */
@Composable
internal fun ConversationDesktopLayout(
    chat: ChatSession?,
    store: AgentStore,
    desktopOpen: Boolean,
    onClose: () -> Unit,
    content: @Composable () -> Unit,
) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val visible = desktopOpen && chat != null
        val beside = visible && maxWidth >= 600.dp
        Row(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxHeight()) { content() }
            if (beside) VerticalDivider()
            Box(if (beside) Modifier.weight(1f).fillMaxHeight() else Modifier.size(0.dp)) {
                if (visible && chat != null) {
                    androidx.activity.compose.BackHandler(enabled = beside, onBack = onClose)
                    DesktopScreen(chat, store, embedded = beside, onClose = onClose)
                }
            }
        }
    }
}

@Composable
internal fun ComputerDesktopScreen(teamId: String, runtimeId: String, store: AgentStore, eligible: () -> Boolean, onClose: () -> Unit) {
    DesktopScreen(teamId, runtimeId, store, runtimeTarget = true, eligible = eligible, onClose = onClose)
}

@Composable
internal fun QuestionDesktop(teamId: String, sessionId: String, display: Int, device: String?, store: AgentStore) {
    var takingOver by remember(teamId, sessionId, display, device) { mutableStateOf(false) }
    DesktopScreen(teamId, sessionId, store, runtimeTarget = false,
        eligible = { true }, onClose = { takingOver = false }, existingDisplay = display, device = device,
        preview = !takingOver, onTakeOver = { takingOver = true })
}

@Composable
internal fun BrowserTabDesktop(chat: ChatSession, tabId: String, store: AgentStore, onClose: () -> Unit) {
    val window = LocalWindowInfo.current.containerSize
    if (window.width <= 0 || window.height <= 0) return
    // The Mac lays out the page in points. Android's equivalent is dp.
    val viewport = with(LocalDensity.current) {
        IntSize(window.width.toDp().value.roundToInt().coerceAtLeast(1),
            window.height.toDp().value.roundToInt().coerceAtLeast(1))
    }
    DesktopScreen(chat.teamId, chat.sessionId, store, runtimeTarget = false,
        eligible = { chat.isOwner && chat.canManage }, onClose = onClose,
        browserTab = BrowserTabTarget(tabId, viewport))
}

@Composable
private fun DesktopScreen(
    teamId: String, targetId: String, store: AgentStore, runtimeTarget: Boolean,
    eligible: () -> Boolean, onClose: () -> Unit, existingDisplay: Int? = null,
    device: String? = null,
    preview: Boolean = false, onTakeOver: () -> Unit = {}, browserTab: BrowserTabTarget? = null,
    embedded: Boolean = false,
) {
    val auth=LocalAuthSession.current; val scope=rememberCoroutineScope(); val lifecycle=LocalLifecycleOwner.current.lifecycle
    val token=auth.token ?: return; val account=auth.user?.id ?: return
    val authRevision=auth.generation; val workspaceRevision=store.workspaceRevision
    val consentRevision=ai.nuphos.android.session.AiAccess.revision
    var foreground by remember { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    val valid by rememberUpdatedState(auth.aiAllowed && eligible() && auth.user?.id==account && auth.token==token &&
        auth.generation==authRevision && store.selectedTeam?.id==teamId && store.workspaceRevision==workspaceRevision &&
        ai.nuphos.android.session.AiAccess.revision==consentRevision && foreground)
    val unreachable = stringResource(R.string.shell_desktop_unreachable)
    val desktop=remember(teamId,targetId,runtimeTarget,existingDisplay,device,preview,browserTab,account,token,authRevision,workspaceRevision,consentRevision,unreachable) {
        DesktopSession(token,teamId,targetId,scope,{ valid && auth.token==token && auth.user?.id==account &&
            auth.generation==authRevision && store.workspaceRevision==workspaceRevision && store.selectedTeam?.id==teamId &&
            ai.nuphos.android.session.AiAccess.revision==consentRevision && auth.aiAllowed && eligible() }, runtimeTarget = runtimeTarget, existingDisplay = existingDisplay, browserTab = browserTab, device = device, unreachable = unreachable)
    }
    val decoder=remember(desktop) { DesktopVideo() }
    val recovery=remember(decoder) { DesktopDecodeRecovery(decoder::drain,decoder::close) }
    var video by remember(desktop) { mutableStateOf(false) }
    val decodeFailed = stringResource(R.string.shell_desktop_decode_failed)
    DisposableEffect(desktop,lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> foreground = true
                Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> {
                    desktop.stop()
                    foreground = false
                    if (!preview) onClose()
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        desktop.onVideo={ w,h,bytes,flags -> decoder.frame(w,h,bytes,flags); video=true }
        decoder.onSize=desktop::resized
        onDispose { lifecycle.removeObserver(observer); desktop.onVideo=null; decoder.onSize=null; desktop.stop(); decoder.surface(null) }
    }
    LaunchedEffect(desktop,valid) { if(valid)desktop.start() else { desktop.stop(); if (!preview) onClose() } }
    LaunchedEffect(decoder) { withContext(Dispatchers.IO) { while(isActive) { if(recovery.tick()) withContext(Dispatchers.Main) { video=false; desktop.fail(decodeFailed) }; delay(16) } } }
    var viewportScale by remember(desktop) { mutableFloatStateOf(1f) }
    val phase = desktop.phase
    LaunchedEffect(desktop, phase) {
        if (existingDisplay != null && !preview && phase == DesktopSession.Phase.Live && !desktop.controlling) {
            desktop.control(true)
        }
    }
    if (preview) {
        BoxWithConstraints {
            val ratio = if (desktop.width > 0 && desktop.height > 0) desktop.width.toFloat() / desktop.height else 16f / 9f
            Box(Modifier.width(minOf(maxWidth, 240.dp * ratio))) {
                DesktopCanvas(desktop, decoder, video)
            }
        }
        desktop.error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        if (phase == DesktopSession.Phase.Failed) {
            NuphosTonalButton(onClick = { recovery.reset(); video = false; desktop.retry() }) { Text(stringResource(R.string.try_again)) }
        }
        NuphosFilledButton(onClick = {
            desktop.stop()
            onTakeOver()
        }, enabled = phase == DesktopSession.Phase.Live) { Text(stringResource(R.string.shell_desktop_take_over)) }
        return
    }
    val viewer: @Composable () -> Unit = {
        MaterialTheme(colorScheme = darkColorScheme(background = Color.Black, surface = Color(0xFF212121))) {
            var keyboard by remember(desktop, desktop.controlling) { mutableStateOf(false) }
            val keyboardInput = remember(desktop, desktop.controlling, keyboard) { TextFieldState() }
            val viewerFocus = remember { FocusRequester() }
            LaunchedEffect(desktop.controlling, keyboard) {
                if (desktop.controlling && !keyboard) viewerFocus.requestFocus()
            }
            val remoteKeyboard = if (desktop.controlling) {
                Modifier
                    .onPreviewKeyEvent { desktop.physicalKey(it.nativeKeyEvent, keyboard, keyboardInput.composition != null) }
                    .focusRequester(viewerFocus)
                    .onFocusChanged { if (!it.hasFocus) desktop.releasePhysicalKeys() }
                    .focusable()
            } else Modifier
            val close: @Composable () -> Unit = {
                ViewerIcon(Icons.Outlined.Close, stringResource(R.string.shell_close), circular = true, onClick = onClose)
            }
            val keyboardControl: @Composable () -> Unit = {
                if (desktop.controlling) {
                    ViewerIcon(Icons.Outlined.Keyboard, stringResource(R.string.shell_desktop_type_on)) { keyboard = !keyboard }
                }
            }
            val windowControl: @Composable () -> Unit = {
                if (desktop.controlling && desktop.canFitWindow) {
                    ViewerIcon(
                        Icons.Outlined.WebAsset,
                        stringResource(if (desktop.showsWindow) R.string.desktop_show_whole else R.string.desktop_fit_window),
                        onClick = desktop::toggleWindow,
                    )
                }
            }
            val controlButton: @Composable () -> Unit = {
                if (phase == DesktopSession.Phase.Live) {
                    NuphosTonalButton(
                        onClick = { desktop.control(!desktop.controlling) },
                        colors = ButtonDefaults.filledTonalButtonColors(containerColor = Color(0xD9313131), contentColor = Color.White),
                        contentPadding = PaddingValues(horizontal = 12.dp),
                    ) {
                        Icon(Icons.Outlined.BackHand, null, Modifier.size(14.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(if (desktop.controlling) R.string.shell_desktop_hand_back else R.string.shell_desktop_take_over))
                    }
                }
            }
            val status: @Composable () -> Unit = {
                when (phase) {
                    DesktopSession.Phase.Connecting -> NuphosSpinner(Modifier.size(24.dp))
                    DesktopSession.Phase.Failed -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(desktop.error ?: stringResource(R.string.shell_desktop_failed), color = Color.White)
                        NuphosTextButton(onClick = { recovery.reset(); video = false; desktop.retry() }) {
                            Text(stringResource(R.string.try_again))
                        }
                    }
                    DesktopSession.Phase.Closed -> Text(stringResource(R.string.shell_desktop_closed), color = Color.White)
                    DesktopSession.Phase.Live -> Unit
                }
            }
            val ratio = when {
                desktop.width > 0 && desktop.height > 0 -> desktop.width.toFloat() / desktop.height
                browserTab != null -> browserTab.viewport.width.toFloat() / browserTab.viewport.height
                else -> 16f / 9f
            }
            BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black).then(remoteKeyboard)) {
                val landscape = maxWidth > maxHeight
                if (browserTab != null) {
                    Column(
                        Modifier.fillMaxSize().systemBarsPadding().imePadding().padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                            val width = minOf(maxWidth, maxHeight * ratio)
                            Box(Modifier.size(width, width / ratio)) {
                                DesktopCanvas(desktop, decoder, video, Modifier.fillMaxHeight())
                            }
                            status()
                        }
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            close()
                            Spacer(Modifier.weight(1f))
                            keyboardControl()
                            controlButton()
                        }
                        if (keyboard && desktop.controlling) DesktopKeyboard(desktop, keyboardInput)
                    }
                } else if (landscape) {
                    val fit = desktop.canFitWindow && desktop.showsWindow && desktop.controlling
                    val width = if (fit) maxWidth else minOf(maxWidth, maxHeight * ratio)
                    val height = if (fit) maxHeight else width / ratio
                    Box(Modifier.align(Alignment.Center).size(width, height)) {
                        DesktopCanvas(desktop, decoder, video, Modifier.fillMaxHeight()) { viewportScale = it }
                    }
                    Box(Modifier.align(Alignment.Center)) { status() }
                    Row(
                        Modifier.align(Alignment.TopCenter).fillMaxWidth().systemBarsPadding().padding(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        close()
                        Spacer(Modifier.weight(1f))
                        windowControl()
                        keyboardControl()
                        controlButton()
                    }
                    if (keyboard && desktop.controlling) {
                        Box(Modifier.align(Alignment.BottomCenter).imePadding().navigationBarsPadding().padding(8.dp)) {
                            DesktopKeyboard(desktop, keyboardInput)
                        }
                    }
                } else {
                    val frameHeight = minOf((maxWidth - 16.dp) / ratio, maxHeight * 0.46f)
                    val width = frameHeight * ratio
                    Column(
                        Modifier.fillMaxSize().systemBarsPadding().imePadding().padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(Modifier.align(Alignment.CenterHorizontally).size(width, frameHeight)) {
                            DesktopCanvas(desktop, decoder, video, Modifier.fillMaxHeight()) { viewportScale = it }
                            Box(Modifier.align(Alignment.Center)) { status() }
                        }
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            close()
                            keyboardControl()
                            windowControl()
                            Spacer(Modifier.weight(1f))
                            controlButton()
                        }
                        if (desktop.controlling) {
                            DesktopKeys(desktop)
                            if (keyboard) DesktopKeyboard(desktop, keyboardInput)
                            else DesktopTrackpad(desktop, viewportScale, Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    }
    if (embedded) {
        viewer()
    } else {
        Dialog(
            onDismissRequest = onClose,
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
            content = viewer,
        )
    }
}

@Composable
private fun ViewerIcon(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, circular: Boolean = false, onClick: () -> Unit) {
    NuphosDisc(
        onClick = onClick,
        modifier = Modifier.size(if (circular) 36.dp else 40.dp, if (circular) 36.dp else 32.dp),
        shape = RoundedCornerShape(if (circular) 18.dp else 8.dp),
        container = Color(0x33FFFFFF),
        ink = Color.White,
    ) { Icon(icon, label, Modifier.size(20.dp)) }
}

@Composable
internal fun DesktopCanvas(session: DesktopSession,decoder: DesktopVideo,video: Boolean, pane: Modifier? = null, onScaleChanged: (Float) -> Unit = {}) {
    var size by remember { mutableStateOf(IntSize.Zero) }
    val density = androidx.compose.ui.platform.LocalDensity.current
    LaunchedEffect(session, size, density, session.canFitWindow, session.controlling, session.showsWindow) {
        if (session.canFitWindow && session.controlling) {
            delay(300)
            with(density) { session.fit(size.width.toDp().value.roundToInt(), size.height.toDp().value.roundToInt()) }
        }
    }
    var viewport by remember(session,session.width,session.height,size) { mutableStateOf(DesktopViewport()) }
    LaunchedEffect(viewport.scale) { onScaleChanged(viewport.scale) }
    LaunchedEffect(session.pointerLocation) {
        viewport=viewport.follow(session.pointerLocation,size.width.toFloat(),size.height.toFloat(),session.width,session.height)
    }
    val pictureLabel=stringResource(R.string.shell_desktop_picture)
    var x by remember { mutableFloatStateOf(0f) }; var y by remember { mutableFloatStateOf(0f) }
    val ratio=if(session.width>0 && session.height>0)session.width.toFloat()/session.height else 1.6f
    fun move(px: Float,py: Float,mask: Int) { if(size.width>0 && size.height>0) { val point=viewport.remote(androidx.compose.ui.geometry.Offset(px,py),size.width.toFloat(),size.height.toFloat(),session.width,session.height); x=point.x; y=point.y; session.pointer(x,y,mask) } }
    val image=remember(session.picture) { session.picture?.let { Bitmap.createBitmap(it,session.width,session.height,Bitmap.Config.ARGB_8888).asImageBitmap() } }
    // Video clears the picture, so a picture is newer than it: as when WebRTC fell back to the WebSocket.
    val showsVideo=video && image==null
    Box(Modifier.fillMaxWidth().then(pane ?: Modifier.aspectRatio(ratio)).background(Color.Black).onSizeChanged { size=it }
        .clipToBounds()
        .semantics { contentDescription=pictureLabel; stateDescription="${(viewport.scale*100).toInt()}%" }
        .pointerInput(session) {
            awaitPointerEventScope {
                var transforming=false
                while(true) {
                    val event=awaitPointerEvent(PointerEventPass.Initial)
                    val fingers=event.changes.count { it.pressed }
                    if(fingers>=2) {
                        if(!transforming) session.pointer(x,y,0)
                        transforming=true
                        viewport=viewport.transform(event.calculateCentroid(useCurrent=false),event.calculatePan(),event.calculateZoom(),size.width.toFloat(),size.height.toFloat())
                    }
                    if(transforming) event.changes.forEach { it.consume() }
                    if(fingers==0) transforming=false
                }
            }
        }
        .pointerInput(session,session.controlling) { detectTapGestures(onTap={ if(session.controlling) { move(it.x,it.y,1); move(it.x,it.y,0) } },onLongPress={ if(session.controlling) { move(it.x,it.y,4); move(it.x,it.y,0) } }) }
        .pointerInput(session,session.controlling) { detectDragGestures(onDragStart={ move(it.x,it.y,1) },onDragEnd={ session.pointer(x,y,0) },onDragCancel={ session.pointer(x,y,0) }) { change,_ -> change.consume(); move(change.position.x,change.position.y,1) } }) {
        Box(Modifier.fillMaxSize().graphicsLayer { transformOrigin=TransformOrigin(0f,0f); scaleX=viewport.scale; scaleY=viewport.scale; translationX=viewport.translation.x; translationY=viewport.translation.y }) {
        if(image!=null) Image(image,stringResource(R.string.shell_desktop_frame),Modifier.fillMaxSize())
        AndroidView(factory={ context -> TextureView(context).apply {
            surfaceTextureListener=object: TextureView.SurfaceTextureListener {
                private var output: Surface?=null
                override fun onSurfaceTextureAvailable(texture: SurfaceTexture,w: Int,h: Int) { output=Surface(texture); decoder.surface(output); session.keyframe() }
                override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture,w: Int,h: Int)=Unit
                override fun onSurfaceTextureUpdated(texture: SurfaceTexture)=Unit
                override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean { decoder.surface(null); output?.release(); output=null; return true }
            }
        } },update={ it.alpha=if(showsVideo)1f else 0f },modifier=Modifier.fillMaxSize())
        session.cursor?.let { cursor ->
            val bitmap=remember(cursor) { Bitmap.createBitmap(cursor.pixels,cursor.width,cursor.height,Bitmap.Config.ARGB_8888).asImageBitmap() }
            androidx.compose.foundation.Canvas(Modifier.fillMaxSize()) {
                if(session.width>0 && session.height>0) {
                    val sx=size.width/session.width; val sy=size.height/session.height
                    drawImage(bitmap,dstOffset=androidx.compose.ui.unit.IntOffset(((session.pointerLocation.x-cursor.hotX)*sx).toInt(),((session.pointerLocation.y-cursor.hotY)*sy).toInt()),dstSize=IntSize((cursor.width*sx).toInt().coerceAtLeast(1),(cursor.height*sy).toInt().coerceAtLeast(1)))
                }
            }
        }
        }
    }
}

@Composable
private fun DesktopKeyboard(session: DesktopSession, input: TextFieldState) {
    LaunchedEffect(input, session) {
        while (isActive) {
            snapshotFlow { input.text.isNotEmpty() && input.composition == null }.first { it }
            if (input.composition != null || input.text.isEmpty()) continue
            val text = input.text.toString()
            if (session.type(text)) {
                input.edit { replace(0, length, "") }
            } else {
                delay(40)
            }
        }
    }
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    LaunchedEffect(focus) {
        focus.requestFocus()
        keyboard?.show()
    }
    DisposableEffect(focus) {
        onDispose {
            focusManager.clearFocus()
            keyboard?.hide()
        }
    }
    val label = stringResource(R.string.shell_desktop_type_on)
    androidx.compose.foundation.text.BasicTextField(
        state = input,
        inputTransformation = InputTransformation.maxLength(4096),
        textStyle = ai.nuphos.android.ui.theme.IosText.body.copy(color = Color.White),
        cursorBrush = androidx.compose.ui.graphics.SolidColor(Color.White),
        modifier = Modifier.fillMaxWidth().background(Color.Black).padding(horizontal = 8.dp, vertical = 6.dp).focusRequester(focus)
            .semantics { contentDescription = label },
        decorator = { field ->
            Box(Modifier.background(Color(0xFF292929), RoundedCornerShape(12.dp)).padding(horizontal = 14.dp, vertical = 12.dp)) {
                if (input.text.isEmpty()) Text(label, color = Color(0xFF9B9B9B), style = ai.nuphos.android.ui.theme.IosText.body)
                field()
            }
        },
    )
}

@Composable
private fun DesktopKeys(session: DesktopSession) {
    val keys = listOf("esc" to 0xff1b, "tab" to 0xff09, "⌃" to 0xffe3, "⌥" to 0xffe9, "⌘" to 0xffeb,
        "⇧" to 0xffe1, "←" to 0xff51, "↑" to 0xff52, "↓" to 0xff54, "→" to 0xff53)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        keys.forEachIndexed { index, (label, code) ->
            Box(
                Modifier.weight(1f).height(42.dp)
                    .background(if (code in session.latchedModifiers) Color(0xFF636363) else Color(0xFF292929), RoundedCornerShape(8.dp))
                    .clickable {
                        if (index in 2..5) session.toggleLatch(code) else session.key(code)
                    },
                contentAlignment = Alignment.Center,
            ) {
                if (label == "⌃") {
                    Icon(Icons.Outlined.KeyboardArrowUp, label, Modifier.size(24.dp), tint = Color.White)
                } else {
                    Text(label, color = Color.White, style = MaterialTheme.typography.labelSmall.copy(
                        fontSize = if (index in 2..5) 17.sp else 14.sp,
                        fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
                    ))
                }
            }
        }
    }
}
