package ai.nuphos.android.desktop

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CropFree
import androidx.compose.material.icons.outlined.DesktopWindows
import kotlin.math.roundToInt
import android.graphics.Bitmap
import android.view.Surface
import android.view.TextureView
import android.graphics.SurfaceTexture
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
internal fun DesktopScreen(chat: ChatSession, store: AgentStore, onClose: () -> Unit) {
    DesktopScreen(chat.teamId, chat.sessionId, store, runtimeTarget = false, eligible = { chat.canOpenDesktop }, onClose = onClose)
}

@Composable
internal fun ComputerDesktopScreen(teamId: String, runtimeId: String, store: AgentStore, eligible: () -> Boolean, onClose: () -> Unit) {
    DesktopScreen(teamId, runtimeId, store, runtimeTarget = true, eligible = eligible, onClose = onClose)
}

@Composable
internal fun QuestionDesktop(teamId: String, sessionId: String, display: Int, store: AgentStore) {
    var takingOver by remember(teamId, sessionId, display) { mutableStateOf(false) }
    DesktopScreen(teamId, sessionId, store, runtimeTarget = false,
        eligible = { true }, onClose = { takingOver = false }, existingDisplay = display,
        preview = !takingOver, onTakeOver = { takingOver = true })
}

@Composable
internal fun BrowserTabDesktop(chat: ChatSession, tabId: String, store: AgentStore, onClose: () -> Unit) {
    DesktopScreen(chat.teamId, chat.sessionId, store, runtimeTarget = false,
        eligible = { chat.isOwner && chat.canManage }, onClose = onClose, browserTab = tabId)
}

@Composable
private fun DesktopScreen(
    teamId: String, targetId: String, store: AgentStore, runtimeTarget: Boolean,
    eligible: () -> Boolean, onClose: () -> Unit, existingDisplay: Int? = null,
    preview: Boolean = false, onTakeOver: () -> Unit = {}, browserTab: String? = null,
) {
    val auth=LocalAuthSession.current; val scope=rememberCoroutineScope(); val lifecycle=LocalLifecycleOwner.current.lifecycle
    val token=auth.token ?: return; val account=auth.user?.id ?: return
    val authRevision=auth.generation; val workspaceRevision=store.workspaceRevision
    val consentRevision=ai.nuphos.android.session.AiAccess.revision
    var foreground by remember { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    val valid by rememberUpdatedState(auth.aiAllowed && eligible() && auth.user?.id==account && auth.token==token &&
        auth.generation==authRevision && store.selectedTeam?.id==teamId && store.workspaceRevision==workspaceRevision &&
        ai.nuphos.android.session.AiAccess.revision==consentRevision && foreground)
    val desktop=remember(teamId,targetId,runtimeTarget,existingDisplay,preview,browserTab,account,token,authRevision,workspaceRevision,consentRevision) {
        DesktopSession(token,teamId,targetId,scope,{ valid && auth.token==token && auth.user?.id==account &&
            auth.generation==authRevision && store.workspaceRevision==workspaceRevision && store.selectedTeam?.id==teamId &&
            ai.nuphos.android.session.AiAccess.revision==consentRevision && auth.aiAllowed && eligible() }, runtimeTarget = runtimeTarget, existingDisplay = existingDisplay, browserTab = browserTab)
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
        onDispose { lifecycle.removeObserver(observer); desktop.onVideo=null; desktop.stop(); decoder.surface(null) }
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
        DesktopCanvas(desktop, decoder, video)
        if (phase == DesktopSession.Phase.Failed) {
            OutlinedButton(onClick = { recovery.reset(); video = false; desktop.retry() }) { Text(stringResource(R.string.shell_retry)) }
        }
        Button(onClick = {
            desktop.stop()
            onTakeOver()
        }, enabled = phase == DesktopSession.Phase.Live) { Text(stringResource(R.string.shell_desktop_take_over)) }
        return
    }
    Dialog(onDismissRequest=onClose,properties=DialogProperties(usePlatformDefaultWidth=false)) {
        Surface(Modifier.fillMaxSize()) {
            val landscape = androidx.compose.ui.platform.LocalConfiguration.current.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
            val controls: @Composable () -> Unit = {
                Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                    Button(onClick={ desktop.control(!desktop.controlling) },enabled=desktop.phase==DesktopSession.Phase.Live) { Text(stringResource(if(desktop.controlling) R.string.shell_desktop_hand_back else R.string.shell_desktop_take_over)) }
                    if (desktop.canFitWindow && desktop.controlling) {
                        IconButton(onClick = desktop::toggleWindow) {
                            Icon(if (desktop.showsWindow) Icons.Outlined.DesktopWindows else Icons.Outlined.CropFree,
                                stringResource(if (desktop.showsWindow) R.string.desktop_show_whole else R.string.desktop_fit_window))
                        }
                    }
                    if(desktop.phase==DesktopSession.Phase.Failed) OutlinedButton(onClick={ recovery.reset(); video=false; desktop.retry() }) { Text(stringResource(R.string.shell_retry)) }
                }
            }
            var panelHeight by remember { mutableIntStateOf(0) }
            var toolbarHeight by remember { mutableIntStateOf(0) }
            var statusHeight by remember { mutableIntStateOf(0) }
            Column(Modifier.fillMaxSize().systemBarsPadding().padding(12.dp).onSizeChanged { panelHeight = it.height }.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(10.dp)) {
                Row(Modifier.fillMaxWidth().onSizeChanged { toolbarHeight = it.height },verticalAlignment=Alignment.CenterVertically) {
                    Text(stringResource(R.string.shell_desktop),Modifier.weight(1f),style=MaterialTheme.typography.titleLarge)
                    if (landscape) controls()
                    TextButton(onClick=onClose) { Text(stringResource(R.string.shell_close)) }
                }
                Text(when(desktop.phase) {
                    DesktopSession.Phase.Connecting -> stringResource(R.string.shell_desktop_connecting)
                    DesktopSession.Phase.Live -> if(desktop.controlling) { if(desktop.display==0) stringResource(R.string.shell_desktop_mac_shared) else stringResource(R.string.shell_desktop_in_control) } else stringResource(R.string.shell_desktop_watching)
                    DesktopSession.Phase.Failed -> desktop.error ?: stringResource(R.string.shell_desktop_failed)
                    DesktopSession.Phase.Closed -> stringResource(R.string.shell_desktop_closed)
                }, modifier = Modifier.onSizeChanged { statusHeight = it.height })
                val pane = if (landscape && desktop.canFitWindow && desktop.showsWindow && desktop.controlling) {
                    val available = with(androidx.compose.ui.platform.LocalDensity.current) {
                        (panelHeight - toolbarHeight - statusHeight).toDp() - 20.dp
                    }
                    Modifier.height(available.coerceAtLeast(64.dp))
                } else null
                DesktopCanvas(desktop,decoder,video,pane) { viewportScale=it }
                if (!landscape) controls()
                if(desktop.controlling) {
                    if(androidx.compose.ui.platform.LocalConfiguration.current.orientation == android.content.res.Configuration.ORIENTATION_PORTRAIT) DesktopTrackpad(desktop,viewportScale)
                    DesktopKeyboard(desktop)
                }
            }
        }
    }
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
        if(image!=null && !video) Image(image,stringResource(R.string.shell_desktop_frame),Modifier.fillMaxSize())
        AndroidView(factory={ context -> TextureView(context).apply {
            surfaceTextureListener=object: TextureView.SurfaceTextureListener {
                private var output: Surface?=null
                override fun onSurfaceTextureAvailable(texture: SurfaceTexture,w: Int,h: Int) { output=Surface(texture); decoder.surface(output); session.keyframe() }
                override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture,w: Int,h: Int)=Unit
                override fun onSurfaceTextureUpdated(texture: SurfaceTexture)=Unit
                override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean { decoder.surface(null); output?.release(); output=null; return true }
            }
        } },update={ it.alpha=if(video)1f else 0f },modifier=Modifier.fillMaxSize())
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
private fun DesktopKeyboard(session: DesktopSession) {
    val input = remember(session) { TextFieldState() }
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
    var modifiers by remember(session.controlling) { mutableStateOf(setOf<Int>()) }
    Text(stringResource(R.string.shell_desktop_keyboard_help),style=MaterialTheme.typography.bodySmall)
    Row(horizontalArrangement=Arrangement.spacedBy(4.dp)) {
        for((label,code) in listOf("Esc" to 0xff1b,"Tab" to 0xff09,"⌫" to 0xff08,"Enter" to 0xff0d)) OutlinedButton(onClick={ session.key(code) },contentPadding=PaddingValues(8.dp)) { Text(label) }
    }
    Row(horizontalArrangement=Arrangement.spacedBy(4.dp)) {
        for((label,code) in listOf("Ctrl" to 0xffe3,"Alt" to 0xffe9,"Shift" to 0xffe1,"⌘" to 0xffeb)) FilterChip(selected=code in modifiers,onClick={ val down=code !in modifiers; session.modifier(code,down); modifiers=if(down)modifiers+code else modifiers-code },label={ Text(label) })
    }
    Row(horizontalArrangement=Arrangement.spacedBy(4.dp)) {
        for((label,code) in listOf("←" to 0xff51,"↑" to 0xff52,"↓" to 0xff54,"→" to 0xff53)) OutlinedButton(onClick={ session.key(code) },contentPadding=PaddingValues(8.dp)) { Text(label) }
    }
    Row(horizontalArrangement=Arrangement.spacedBy(4.dp)) {
        for((label,mask) in listOf(stringResource(R.string.shell_desktop_scroll_up) to 8,stringResource(R.string.shell_desktop_scroll_down) to 16)) OutlinedButton(onClick={ session.pointer(session.width/2f,session.height/2f,mask); session.pointer(session.width/2f,session.height/2f,0) }) { Text(label) }
    }
    OutlinedTextField(
        state = input,
        inputTransformation = InputTransformation.maxLength(4096),
        label = { Text(stringResource(R.string.shell_desktop_type_on)) },
        modifier = Modifier.fillMaxWidth(),
    )
}
