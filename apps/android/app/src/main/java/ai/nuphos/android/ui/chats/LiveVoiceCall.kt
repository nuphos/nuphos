package ai.nuphos.android.ui.chats

import ai.nuphos.android.livevoice.ChannelSessionLiveVoiceLink
import ai.nuphos.android.livevoice.LiveVoiceApi
import ai.nuphos.android.livevoice.LiveVoiceAudioEngine
import ai.nuphos.android.livevoice.LiveVoiceEnd
import ai.nuphos.android.livevoice.LiveVoicePhase
import ai.nuphos.android.livevoice.LiveVoiceSession
import ai.nuphos.android.livevoice.LiveVoiceUsage
import ai.nuphos.android.livevoice.OkHttpLiveVoiceTransport
import ai.nuphos.android.readaloud.ReadAloud
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * What a 1:1 Bot chat knows of a live voice call: this month's use, the call in progress and the notice a
 * finished one leaves. The call lives only while the chat is on screen in the foreground, as on iOS, and
 * runs no foreground service.
 */
@Stable
internal class LiveVoiceCall(
    private val session: ChannelSession,
    private val store: AgentStore,
    private val token: String?,
    private val context: Context,
    private val askMicrophone: suspend () -> Boolean,
) {
    var usage by mutableStateOf<LiveVoiceUsage?>(null)
    var call by mutableStateOf<LiveVoiceSession?>(null)
        private set
    var notice by mutableStateOf<LiveVoiceEnd?>(null)

    val active: Boolean get() = call?.isActive == true

    /** A call can be offered here: a Bot's own chat, writable, with voice available to the team. */
    val offered: Boolean get() = session.botId != null && !session.readOnly && usage?.available == true

    suspend fun loadUsage() {
        val token = token ?: return
        if (session.botId == null) return
        usage = runCatching { LiveVoiceApi.usage(token, session.teamId) }.getOrNull() ?: usage
    }

    fun start() {
        val botId = session.botId
        val token = token
        if (call != null || !offered || botId == null || token == null) return
        notice = null
        // Voice is included with a subscription: say so before the microphone is asked for.
        if (usage?.subscribed == false) { notice = LiveVoiceEnd.SubscriptionRequired; return }
        val next = LiveVoiceSession(
            channelId = session.channelId,
            botName = session.title,
            baselinePostIds = session.posts.mapTo(HashSet()) { it.id },
            api = LiveVoiceApi(token, session.teamId),
            link = ChannelSessionLiveVoiceLink(session, store, botId),
            transport = OkHttpLiveVoiceTransport(),
            audioFactory = { LiveVoiceAudioEngine(context) },
            requestMicPermission = askMicrophone,
            // Its own scope: the call's last request to the server goes out after the screen has gone.
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
        )
        call = next
        // The call takes the audio; a reply read aloud stops first.
        ReadAloud.stop()
        next.start(usage?.subscribed)
    }

    fun end() { call?.end() }

    /** The call is over: the chat reads what the Bot posted meanwhile, and a limit or error stays as a notice. */
    suspend fun finish(ended: LiveVoiceSession) {
        if (call !== ended) return
        call = null
        notice = ended.endReason?.takeIf { it != LiveVoiceEnd.User }
        session.refresh(force = true)
    }
}

@Composable
internal fun rememberLiveVoiceCall(session: ChannelSession): LiveVoiceCall {
    val context = LocalContext.current
    val store = LocalAgentStore.current
    val token = LocalAuthSession.current.token
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var pending by remember { mutableStateOf<CompletableDeferred<Boolean>?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        pending?.complete(granted)
        pending = null
    }
    val state = remember(session, store, token) {
        LiveVoiceCall(session, store, token, context.applicationContext) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) true
            else CompletableDeferred<Boolean>().also { pending = it; permission.launch(Manifest.permission.RECORD_AUDIO) }.await()
        }
    }
    // Asked again when the app comes back: the last answer may have failed or be out of date.
    LaunchedEffect(state, lifecycle, session.botId) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { state.loadUsage() }
    }
    // A call ends when the app leaves the foreground or the chat is left.
    DisposableEffect(state, lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) state.end() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); state.end() }
    }
    val current = state.call
    val over = current?.phase == LiveVoicePhase.Ended
    LaunchedEffect(current, over) { if (current != null && over) state.finish(current) }
    // New or answered questions may settle a request the Bot is working on.
    LaunchedEffect(state, session.questions.size) { state.call?.notifyChannelChanged() }
    val view = LocalView.current
    DisposableEffect(state.active) {
        view.keepScreenOn = state.active
        onDispose { view.keepScreenOn = false }
    }
    return state
}
