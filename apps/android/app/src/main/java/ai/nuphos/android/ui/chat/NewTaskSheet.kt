package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.Canvas
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.People
import kotlinx.coroutines.launch
import ai.nuphos.android.R
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.shape.RoundedCornerShape
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.agent.NewTaskComposer
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.ui.components.NuphosMenu

internal val LocalNewTaskRequest = staticCompositionLocalOf<(() -> Unit)?> { null }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewTaskLauncher(nav: NavHostController) {
    val store = LocalAgentStore.current
    val request = LocalNewTaskRequest.current
    val latestRequest by rememberUpdatedState(request)
    val auth = LocalAuthSession.current
    var openLocal by rememberSaveable(auth.user?.id, store.selectedTeam?.id) { mutableStateOf(false) }
    fun launch() { latestRequest?.invoke() ?: run { openLocal = true } }
    LaunchedEffect(request != null, openLocal) { if (request != null && openLocal) { request.invoke(); openLocal = false } }
    val app = LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication
    val shared by app.incomingShares.state.collectAsState()
    LaunchedEffect(shared?.id, shared?.destination) {
        if (shared?.destination?.destination == ai.nuphos.android.session.ComposerDrafts.Destination.NewChat) launch()
    }
    NuphosTonalButton(onClick = ::launch, modifier = Modifier.fillMaxWidth().padding(16.dp).testTag("new-task-open")) {
        Text(stringResource(R.string.new_task_title))
    }
    if (openLocal && request == null) NewTaskSheet(nav) { openLocal = false }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NewTaskSheet(nav: NavHostController, voiceRequest: Long = 0, onDismiss: () -> Unit) {
    val auth = LocalAuthSession.current
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    val app = LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication
    // Opened for a system share: it can go to one of the viewer's Bots instead of a new task (#5751).
    val share = remember { app.incomingShares.state.value?.takeIf { it.destination?.destination == ai.nuphos.android.session.ComposerDrafts.Destination.NewChat } }
    val bots = store.bots.filter { it.isBot }
    var sendRequest by remember { mutableStateOf<SendRequest?>(null) }
    fun openBot(botId: String) {
        val team = store.selectedTeam?.id ?: return
        val workspace = store.workspaceRevision
        scope.launch(kotlinx.coroutines.Dispatchers.Main.immediate) {
            val chat = store.openBotChat(botId) ?: return@launch
            if (store.selectedTeam?.id != team || store.workspaceRevision != workspace) return@launch
            // The composer hands over what it holds through its own send checks; the chat's composer puts it first.
            // Refused, by the composer or here: the share stays here, and the menu can be used again.
            lateinit var request: SendRequest
            request = SendRequest(refused = { if (sendRequest === request) sendRequest = null }) { submission ->
                val channel = store.channelSession(chat)?.takeIf { store.selectedTeam?.id == team && store.workspaceRevision == workspace }
                    ?: return@SendRequest false
                if (submission.text.isNotEmpty() || submission.attachments.isNotEmpty()) channel.shared = submission
                onDismiss()
                nav.navigate("channel/${android.net.Uri.encode(chat)}") { launchSingleTop = true }
                true
            }
            sendRequest = request
        }
    }
    // A share through a Bot's Direct Share shortcut opens that Bot once the Bots are listed; any other id stays here.
    var suggested by remember { mutableStateOf(share?.let { app.incomingShares.takeSuggestedBot(it.id) }) }
    LaunchedEffect(suggested, store.channelsLoaded, bots) {
        val id = suggested ?: return@LaunchedEffect
        if (!store.channelsLoaded) return@LaunchedEffect
        suggested = null
        ai.nuphos.android.session.BotShareShortcuts.bot(id, bots)?.let { openBot(it.sessionId) }
    }
    store.botChatError?.let { message ->
        NuphosAlertDialog(
            onDismissRequest = { store.clearBotChatError() },
            text = { Text(message) },
            dismissButton = { NuphosDialogButton(onClick = { store.clearBotChatError() }) { Text(stringResource(R.string.chats_ok)) } },
            confirmButton = { NuphosDialogButton(onClick = {
                val botId = store.botChatFailedId
                store.clearBotChatError()
                botId?.let(::openBot)
            }) { Text(stringResource(R.string.try_again)) } },
        )
    }
    // HomeView.swift's New Task: a NavigationStack sheet at the large detent on Theme.chatCanvas, an inline "New Task"
    // title between a Cancel capsule and, for a share, the Bots menu. A single detent hides the grabber.
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(
        onDismissRequest = onDismiss,
        // The Account sheet's container (AccountPage.kt `AccountSheet`): it always stops 8dp under the status bar, with
        // 38dp top corners and no grabber, so the screen behind shows above it even while the keyboard is up; the
        // keyboard shortens the sheet rather than pushing it over the status bar.
        modifier = Modifier
            .imePadding().fillMaxHeight().testTag("new-task-sheet"),
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = RoundedCornerShape(topStart = 38.dp, topEnd = 38.dp),
        containerColor = ai.nuphos.android.ui.theme.LocalChatCanvas.current,
        dragHandle = null,
    ) {
        NuphosSheetHeader(
            title = stringResource(R.string.new_task_title),
            onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss),
            closeContentDescription = stringResource(R.string.new_task_cancel),
            closeModifier = Modifier.testTag("new-task-cancel"),
            actions = {
                if (share != null && bots.isNotEmpty()) Box {
                    var menu by remember { mutableStateOf(false) }
                    NuphosIconButton(onClick = { menu = true }, enabled = store.openingBotId == null && sendRequest == null,
                        contentDescription = stringResource(R.string.chats_bots), modifier = Modifier.testTag("new-task-bots")) { tint ->
                        Icon(Icons.Outlined.People, contentDescription = null, tint = tint, modifier = Modifier.fillMaxSize())
                    }
                    NuphosMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        bots.forEach { bot ->
                            NuphosMenuItem(text = bot.displayTitle, onClick = { menu = false; openBot(bot.sessionId) },
                                modifier = Modifier.testTag("new-task-bot-${bot.sessionId}"))
                        }
                    }
                }
            },
        )
        Column(Modifier.fillMaxWidth().weight(1f).layout { measurable, constraints ->
            val greeting = measurable.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
            layout(constraints.maxWidth, constraints.maxHeight) {
                if (greeting.height <= constraints.maxHeight) {
                    greeting.placeRelative(0, (constraints.maxHeight - greeting.height) / 2)
                }
            }
        }.padding(horizontal = 24.dp, vertical = 32.dp), horizontalAlignment = Alignment.Start) {
            val firstName = auth.user?.name.orEmpty().trim().split(' ', '\t', '\n').firstOrNull().orEmpty()
            Canvas(Modifier.size(36.dp)) {
                val x = size.width / 24f
                val y = size.height / 24f
                val star = Path().apply {
                    moveTo(12*x, 0f)
                    cubicTo(12*x, 6.6f*y, 17.4f*x, 12*y, 24*x, 12*y)
                    cubicTo(17.4f*x, 12*y, 12*x, 17.4f*y, 12*x, 24*y)
                    cubicTo(12*x, 17.4f*y, 6.6f*x, 12*y, 0f, 12*y)
                    cubicTo(6.6f*x, 12*y, 12*x, 6.6f*y, 12*x, 0f)
                    close()
                }
                drawPath(star, Brush.sweepGradient(listOf(Color(0xffff80c0), Color(0xff9966ff), Color.Cyan, Color(0xffff80c0), Color.Yellow, Color(0xffff80c0))))
                scale(0.72f) {
                    drawPath(star, Brush.radialGradient(listOf(Color.White, Color(0xfff5f2ff), Color(0xffede8ff))))
                }
            }
            Spacer(Modifier.height(20.dp))
            Text(if (firstName.isEmpty()) stringResource(R.string.new_task_welcome)
                else stringResource(R.string.new_task_welcome_name, firstName), style = IosText.title2Bold.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold),
                color = ai.nuphos.android.ui.theme.NuphosTheme.colors.textPrimary)
        }
        NewTaskComposer(nav, bottomPadding = 8.dp, onSubmitted = onDismiss, sendRequest = sendRequest, voiceRequest = voiceRequest)
    }
}
