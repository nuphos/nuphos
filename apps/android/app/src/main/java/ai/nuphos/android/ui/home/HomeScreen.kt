package ai.nuphos.android.ui.home

import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.LocalDarkTheme
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.MonitorHeart
import androidx.compose.ui.semantics.selected
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.MonitorHeart
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.CircularProgressIndicator
import ai.nuphos.android.ui.components.NuphosMenu
import ai.nuphos.android.ui.components.NuphosMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Button
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffold
import androidx.compose.material3.adaptive.layout.PaneAdaptedValue
import androidx.compose.material3.adaptive.layout.ThreePaneScaffoldValue
import androidx.compose.material3.adaptive.layout.calculatePaneScaffoldDirective
import ai.nuphos.android.ui.agent.NewChatComposer
import androidx.navigation.navArgument
import ai.nuphos.android.model.HomePage
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.data.InvitationsApi
import ai.nuphos.android.model.Team
import ai.nuphos.android.data.WorkspaceApi
import ai.nuphos.android.session.InvitationsStore
import ai.nuphos.android.session.WorkspaceSetupStore
import ai.nuphos.android.ui.invitations.InvitationsBanner
import ai.nuphos.android.ui.invitations.InvitationsSheet
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.ui.workspace.CreateTeamSheet
import ai.nuphos.android.ui.workspace.WorkspaceSetupSheet
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.TeamBoardsApi
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.PlansStore
import ai.nuphos.android.session.TeamBoardsStore
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.ConnectorIntents
import ai.nuphos.android.session.PersonalCredentialReturns
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.connectors.ConnectedEntry
import ai.nuphos.android.ui.connectors.ConnectorsPage
import ai.nuphos.android.ui.connectors.rememberConnectorsNavigation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.material3.Badge
import androidx.lifecycle.repeatOnLifecycle
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalPlansStore
import ai.nuphos.android.ui.agent.AgentPage
import ai.nuphos.android.ui.boards.TeamBoardScreen
import ai.nuphos.android.ui.boards.TeamBoardsPage
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.chat.NewTaskSheet
import ai.nuphos.android.ui.chat.LocalNewTaskRequest
import ai.nuphos.android.session.HomeCreation
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.components.SetupEmptyState
import ai.nuphos.android.ui.plans.PlanDetailScreen
import ai.nuphos.android.ui.chats.CreateBotDialog
import ai.nuphos.android.ui.profile.AccountSheet
import ai.nuphos.android.ui.profile.ProfileSheet
import ai.nuphos.android.ui.profile.PushedPage
import ai.nuphos.android.ui.profile.TeamAvatar
import ai.nuphos.android.ui.profile.TwoFactorResume
import ai.nuphos.android.ui.profile.WorkspacePickerContent
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.login.SplashScreen
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes

/** Reads the teams; an expired sign-in signs out, unless the account or its AI access changed meanwhile. */
private suspend fun AgentStore.loadTeamsOrSignOut(auth: AuthSession) {
    val generation = auth.generation
    val token = auth.token
    val access = AiAccess.bind(token.orEmpty())
    loadTeams {
        if (auth.generation == generation && auth.token == token && access())
            auth.signOut(NuphosApi.Failure.Unauthorized.message)
    }
}

@OptIn(androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun HomeRoute(
    user: NuphosUser,
    agentStore: AgentStore,
    plansStore: PlansStore,
    connectorsStore: ConnectorsStore,
    firstBotChat: ai.nuphos.android.data.OnboardingBotChat? = null,
) {
    val assists = (LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication).assistRequests
    val assistRequest by assists.pending.collectAsState()
    // The id of an assist gesture taken here, until the home screen has opened the new task with voice input.
    var assistVoice by remember { mutableStateOf(0L) }
    val shareDrafts = (LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication).incomingShares
    val membershipAuth = LocalAuthSession.current
    val strings = androidx.compose.ui.platform.LocalResources.current
    // Keep the controller registered for Activity state restoration while memberships load.
    val nav = rememberNavController()
    val newChatComposer = remember(nav) { movableContentOf { NewChatComposer(nav) } }
    LaunchedEffect(agentStore) { agentStore.loadTeamsOrSignOut(membershipAuth) }
    val token = LocalAuthSession.current.token.orEmpty()
    CompositionLocalProvider(
        LocalAgentStore provides agentStore,
        LocalPlansStore provides plansStore,
        LocalConnectorsStore provides connectorsStore,
    ) {
        LaunchedEffect(agentStore.selectedTeam) { connectorsStore.select(agentStore.selectedTeam) }
        LaunchedEffect(connectorsStore, connectorsStore.team?.id) {
            if (connectorsStore.team != null) ConnectorIntents.callback.collect { uri ->
                if (uri != null) {
                    ConnectorIntents.callback.value = null
                    connectorsStore.handleCallback(uri)
                }
            }
        }
        PersonalCredentialReturns(connectorsStore)
        LaunchedEffect(connectorsStore) {
            while (true) { delay(1000); connectorsStore.expire() }
        }
        // Keep NavHost attached during membership loading so restored entries receive lifecycle events.
        // Defer team-bound screens and link resolution until the selected workspace is known.
        val membershipsLoading = agentStore.selectedTeam == null &&
            agentStore.teamsPhase in setOf(AgentStore.Phase.Idle, AgentStore.Phase.Loading)
        val links = (LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication).conversationLinks
        val pendingLink by links.value.collectAsState()
        var linkError by remember(token, user.id) { mutableStateOf<String?>(null) }
        // A spinner while a link or notification learns whether it names a chat or a Task, as iOS.
        var openingLink by remember(token, user.id) { mutableStateOf<ai.nuphos.android.session.PendingConversationLink.Request?>(null) }
        // The system's assist gesture: back to Home, then a new task that starts listening. A request nobody
        // could answer yet (signed out, consent pending, no runtime) waits and expires instead of recording later.
        LaunchedEffect(assistRequest, user.id, membershipAuth.generation, membershipAuth.aiAllowed, agentStore.selectedTeam?.id,
            agentStore.creationRuntimes, membershipsLoading) {
            val request = assistRequest ?: return@LaunchedEffect
            if (membershipsLoading || membershipAuth.user?.id != user.id || !membershipAuth.aiAllowed ||
                agentStore.selectedTeam == null || !HomeCreation.canStart(agentStore.creationRuntimes)) return@LaunchedEffect
            if (!assists.take(request.id)) return@LaunchedEffect
            nav.popBackStack("home", false)
            assistVoice = request.id
        }
        LaunchedEffect(pendingLink, token, user.id, membershipAuth.generation, membershipAuth.aiAllowed, agentStore.workspaceRevision, membershipsLoading) {
            if (membershipsLoading) return@LaunchedEffect
            val request = pendingLink ?: return@LaunchedEffect
            if (!membershipAuth.aiAllowed || membershipAuth.user?.id != user.id) return@LaunchedEffect
            val generation = membershipAuth.generation
            val workspaceRevision = agentStore.workspaceRevision
            val access = AiAccess.bind(token)
            fun current() = membershipAuth.generation == generation && membershipAuth.token == token &&
                membershipAuth.user?.id == user.id && access() && links.value.value == request &&
                agentStore.workspaceRevision == workspaceRevision
            linkError = null
            openingLink = request
            try {
                val resolved = ai.nuphos.android.session.ConversationLinkAccess(
                    memberships = { WorkspaceApi(token).memberships() },
                    teamId = { team: ai.nuphos.android.model.Team -> team.id },
                    conversation = { destination ->
                        NuphosApi.conversationDetail(token, destination.teamId, destination.conversationId, tail = 1, runtimeState = false)
                    },
                ).resolve(request.destination, ::current)
                // Navigation and workspace mutations require the Android main thread.
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main.immediate) {
                    if (!current()) return@withContext
                    if (resolved == null) {
                        links.complete(request)
                        linkError = strings.getString(R.string.shell_link_unavailable)
                    } else if (agentStore.acceptMemberships(resolved.first, resolved.second.id)) {
                        // Its detail decides the screen, so a chat never shows the Task screen first.
                        val route = if (resolved.third.isChannel) "channel" else "conversation"
                        nav.navigate("$route/${android.net.Uri.encode(request.destination.conversationId)}") {
                            popUpTo("home")
                            launchSingleTop = true
                        }
                        links.complete(request)
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main.immediate) {
                    if (current()) {
                        if (e is NuphosApi.Failure.Unauthorized || (e is NuphosApi.Failure.Http && e.code in setOf(403, 404))) {
                            val key = ai.nuphos.android.session.ComposerDrafts.Key(user.id, request.destination.teamId,
                                ai.nuphos.android.session.ComposerDrafts.Destination.Chat(request.destination.conversationId))
                            shareDrafts.drop(key)
                        }
                        if (!current()) return@withContext
                        linkError = when (e) {
                            is NuphosApi.Failure.Unauthorized -> strings.getString(R.string.shell_link_expired)
                            is NuphosApi.Failure.Http -> if (e.code == 403 || e.code == 404)
                                strings.getString(R.string.shell_link_unavailable)
                                else strings.getString(R.string.shell_link_retry)
                            else -> strings.getString(R.string.shell_link_offline)
                        }
                        // Completing this request cancels its LaunchedEffect; do it after the awaited cleanup and error update.
                        links.complete(request)
                    }
                }
            } finally {
                if (openingLink == request) openingLink = null
            }
        }
        linkError?.let { message ->
            AlertDialog(onDismissRequest = { linkError = null }, title = { Text(stringResource(R.string.shell_link_error_title)) },
                text = { Text(message) }, confirmButton = { TextButton(onClick = { linkError = null }) { Text(stringResource(R.string.shell_ok)) } })
        }
        val notifications = (LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication).localNotifications
        val notificationAuth = LocalAuthSession.current
        var openingNotification by remember(token, user.id) { mutableStateOf<ai.nuphos.android.notifications.LocalNotificationTarget?>(null) }
        ai.nuphos.android.notifications.NotificationNavigationEffect(notifications.pending,
            notificationAuth.user?.id, agentStore.selectedTeam?.id, notificationAuth.aiAllowed,
            agentStore.teamsPhase == AgentStore.Phase.Loaded) { target ->
            // Another workspace's notification switches to it first, as iOS and the workspace picker do.
            val team = agentStore.teams.firstOrNull { it.id == target.teamId }
            if (team != null && agentStore.selectedTeam?.id != team.id) {
                nav.popBackStack("home", false)
                agentStore.select(team)
            }
            // A workspace no longer listed opens nothing. A listed chat opens at once.
            // Otherwise its detail decides whether it opens as a chat or a Task.
            when {
                agentStore.selectedTeam?.id != target.teamId -> Unit
                agentStore.channel(target.sessionId) != null ->
                    nav.navigate("channel/${android.net.Uri.encode(target.sessionId)}") { launchSingleTop = true }
                else -> openingNotification = target
            }
        }
        LaunchedEffect(openingNotification, agentStore.workspaceRevision) {
            val target = openingNotification ?: return@LaunchedEffect
            // A failed read opens the Task route, which still shows a chat the list has learned meanwhile.
            val isChannel = try {
                NuphosApi.conversationDetail(token, target.teamId, target.sessionId, tail = 1, runtimeState = false).isChannel
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                false
            }
            if (openingNotification != target) return@LaunchedEffect
            openingNotification = null
            if (agentStore.selectedTeam?.id != target.teamId) return@LaunchedEffect
            nav.navigate("${if (isChannel) "channel" else "conversation"}/${android.net.Uri.encode(target.sessionId)}") { launchSingleTop = true }
        }
        ai.nuphos.android.ui.chat.IncomingShareSheet(nav)
        // The cloud tour's first Bot, as iOS `firstBotChat`: its workspace, then its chat, once.
        var firstChatOpened by rememberSaveable { mutableStateOf(firstBotChat == null) }
        LaunchedEffect(agentStore.teamsPhase, agentStore.teams) {
            val target = firstBotChat ?: return@LaunchedEffect
            if (firstChatOpened || agentStore.teamsPhase != AgentStore.Phase.Loaded) return@LaunchedEffect
            firstChatOpened = true
            val team = agentStore.teams.firstOrNull { it.id == target.teamId } ?: return@LaunchedEffect
            agentStore.select(team)
            if (agentStore.channelSession(target.sessionId, target.title) == null) return@LaunchedEffect
            nav.navigate("channel/${android.net.Uri.encode(target.sessionId)}") { launchSingleTop = true }
        }
        val entry by nav.currentBackStackEntryAsState()
        val showingDetail = entry?.destination?.route?.let { it != "home" } == true
        val info = currentWindowAdaptiveInfoV2()
        val wide = info.windowSizeClass.isWidthAtLeastBreakpoint(600)
        // Shared by the Boards tab and the open Board; another team or account starts over.
        val boards = remember(token, agentStore.selectedTeam?.id) {
            agentStore.selectedTeam?.let { TeamBoardsStore(TeamBoardsApi(token, it.id)) }
        }
        LaunchedEffect(showingDetail) {
            if (!showingDetail && !membershipsLoading) agentStore.refreshOnResume()
        }
        Box(Modifier.fillMaxSize()) {
            AdaptiveHomePanes(
                wide = wide,
                showingDetail = showingDetail,
                listPane = {
                    Box(Modifier.fillMaxSize()) {
                        if (membershipsLoading) SplashScreen()
                        else HomeScreen(user, nav,
                            showComposer = !wide,
                            // On a phone the list pane stays composed behind an open chat; it must not poll there.
                            listVisible = wide || !showingDetail,
                            selectedSessionId = entry?.arguments?.getString("id"), newChatComposer = newChatComposer,
                            boards = boards, wide = wide, detailEmpty = !showingDetail,
                            selectedBoardId = entry?.arguments?.getString("boardId"),
                            assistVoice = assistVoice, onAssistVoiceOpened = { assistVoice = 0 })
                    }
                },
                detailPane = {
                    NavHost(nav, startDestination = "home") {
                        composable("home") {
                            if (wide && !membershipsLoading) Column(Modifier.fillMaxSize().safeDrawingPadding().wrapContentWidth(Alignment.CenterHorizontally).widthIn(max = 720.dp)) {
                                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                                    Text(stringResource(R.string.shell_start_new_task), style = MaterialTheme.typography.headlineSmall)
                                }
                                newChatComposer()
                            }
                        }
                        composable(
                            "conversation/{id}?fresh={fresh}",
                            arguments = listOf(
                                navArgument("id") { type = NavType.StringType },
                                navArgument("fresh") { type = NavType.BoolType; defaultValue = false },
                            ),
                        ) { entry ->
                            val id = entry.arguments?.getString("id").orEmpty()
                            val fresh = entry.arguments?.getBoolean("fresh") == true
                            if (membershipsLoading) SplashScreen()
                            // A link or notification can name a chat: it opens as a chat, never as an agent.
                            else if (!fresh && agentStore.channel(id) != null)
                                ai.nuphos.android.ui.chats.ChannelScreen(sessionId = id, onBack = { nav.popBackStack() },
                                    onLink = ai.nuphos.android.ui.chat.rememberLinkHandler(nav),
                                    onOpenTask = { bot -> nav.navigate("conversation/${android.net.Uri.encode(bot)}") { launchSingleTop = true } })
                            else ConversationScreen(sessionId = id, fresh = fresh, onBack = { nav.popBackStack() }, nav = nav,
                                newChat = wide)
                        }
                        composable("channel/{id}") { entry ->
                            val id = entry.arguments?.getString("id").orEmpty()
                            if (membershipsLoading) SplashScreen()
                            else ai.nuphos.android.ui.chats.ChannelScreen(sessionId = id, onBack = { nav.popBackStack() },
                                onLink = ai.nuphos.android.ui.chat.rememberLinkHandler(nav),
                                onOpenTask = { bot -> nav.navigate("conversation/${android.net.Uri.encode(bot)}") { launchSingleTop = true } },
                                onboarding = firstBotChat?.takeIf { it.sessionId == id })
                        }
                        composable("dock-connectors") {
                            if (membershipsLoading) SplashScreen()
                            // The connected list and a service's accounts push over the whole page, header included.
                            else Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                                val connectors = rememberConnectorsNavigation()
                                ConnectorsPage(connectors) { catalog ->
                                    Column(Modifier.fillMaxSize()) {
                                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                                            TextButton(onClick = { nav.popBackStack() }) { Text(stringResource(R.string.chat_back)) }
                                            Text(stringResource(R.string.shell_page_connectors), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                                            ConnectedEntry(connectors)
                                        }
                                        Box(Modifier.weight(1f)) { catalog() }
                                    }
                                }
                            }
                        }
                        composable("plan/{id}") { entry ->
                            val id = entry.arguments?.getString("id").orEmpty()
                            if (membershipsLoading) SplashScreen()
                            else PlanDetailScreen(planId = id, nav = nav, teamId = agentStore.selectedTeam?.id)
                        }
                        composable(BOARD_ROUTE) { entry ->
                            val id = entry.arguments?.getString("boardId").orEmpty()
                            if (boards == null) SplashScreen()
                            else key(id) { TeamBoardScreen(boards, id, wide, onBack = { nav.popBackStack() }) }
                        }
                    }
                },
            )
            if (openingLink != null || openingNotification != null)
                CircularProgressIndicator(Modifier.align(Alignment.Center))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeScreen(
    user: NuphosUser,
    nav: NavHostController,
    showComposer: Boolean = true,
    selectedSessionId: String? = null,
    newChatComposer: @Composable () -> Unit = { NewChatComposer(nav) },
    listVisible: Boolean = true,
    startOnChats: Boolean = true,
    boards: TeamBoardsStore? = null,
    wide: Boolean = false,
    detailEmpty: Boolean = true,
    selectedBoardId: String? = null,
    /** The system assist gesture to answer: open a new task and start voice input. */
    assistVoice: Long = 0,
    onAssistVoiceOpened: () -> Unit = {},
) {
    val store = LocalAgentStore.current
    val toolbarFocus = androidx.compose.ui.platform.LocalFocusManager.current
    var page by rememberSaveable(user.id) { mutableStateOf(if (startOnChats) HomePage.launch.route else HomePage.Agent.route) }
    val shares = (LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication).incomingShares
    val shared by shares.state.collectAsState()
    val current = HomePage.fromRoute(page)
    val unavailablePage = HomePage.unavailableRoute(page)
    // The Inbox's open question, told by its page, so the Home bar steps aside for the detail's own.
    var inboxDetail by remember { mutableStateOf(false) }
    // As iOS `HomeView`: a conversation opened from the Inbox (a tapped push, or the detail's arrow) leaves the Inbox
    // for Bots, or Tasks, under it, so Back lands on a list and the question is closed.
    val openedId = nav.currentBackStackEntryAsState().value?.arguments?.getString("id")
    LaunchedEffect(openedId) {
        if (openedId != null && HomePage.fromRoute(page) == HomePage.Inbox) {
            page = (if (store.channel(openedId) != null) HomePage.Chats else HomePage.Agent).route
        }
    }
    val context = LocalContext.current
    var showProfile by remember { mutableStateOf(TwoFactorResume.pending(context)) }
    var showSetup by remember { mutableStateOf(false) }
    var showInvitations by remember { mutableStateOf(false) }
    // The switcher's Create team and Team members, as iOS's `TeamSwitcherPopover` sheets.
    var showCreateTeam by remember { mutableStateOf(false) }
    val auth = LocalAuthSession.current
    var showTeamMembers by remember(user.id, auth.generation, store.workspaceRevision) { mutableStateOf(false) }
    var showWorkspacePicker by remember(user.id, auth.generation, store.workspaceRevision, AiAccess.revision) { mutableStateOf(false) }
    var showRuntimes by rememberSaveable(user.id, auth.generation, store.workspaceRevision, AiAccess.revision) { mutableStateOf(false) }
    var showNewBot by remember(auth.generation, store.workspaceRevision, AiAccess.revision) { mutableStateOf(false) }
    var showNewTask by rememberSaveable(auth.generation, store.workspaceRevision, AiAccess.revision) { mutableStateOf(false) }
    var showCreateMenu by remember(auth.generation, store.workspaceRevision, AiAccess.revision) { mutableStateOf(false) }
    var showNewGroupChat by remember(auth.generation, store.workspaceRevision, AiAccess.revision) { mutableStateOf(false) }
    LaunchedEffect(shared?.id, shared?.destination) {
        if (shared?.destination?.destination == ai.nuphos.android.session.ComposerDrafts.Destination.NewChat) {
            page = HomePage.Agent.route
            showRuntimes = false; showWorkspacePicker = false; showProfile = false; showCreateMenu = false
        }
    }
    var sheetVoice by remember { mutableStateOf(0L) }
    LaunchedEffect(assistVoice) {
        if (assistVoice == 0L) return@LaunchedEffect
        page = HomePage.Agent.route
        showRuntimes = false; showWorkspacePicker = false; showProfile = false; showCreateMenu = false
        showNewBot = false; showNewGroupChat = false
        sheetVoice = assistVoice
        showNewTask = true
        onAssistVoiceOpened()
    }
    val canCreate = auth.aiAllowed && store.selectedTeam != null &&
        HomeCreation.canStart(store.creationRuntimes)
    val setupScope = rememberCoroutineScope()
    val setupStrings = androidx.compose.ui.platform.LocalResources.current
    var setupEpoch by remember { mutableStateOf(0L) }
    val setup = remember(store, auth.generation, auth.token, AiAccess.revision, setupEpoch) {
        val accountGeneration = auth.generation
        val token = auth.token.orEmpty()
        val access = AiAccess.bind(token)
        var workspaceRevision = store.workspaceRevision
        val current = { auth.generation == accountGeneration && auth.token == token && auth.user?.id == user.id &&
            access() && store.workspaceRevision == workspaceRevision }
        WorkspaceSetupStore(WorkspaceApi(token), setupScope, current,
            { saved, selected ->
                if (!current()) false else {
                    val accepted = store.acceptMemberships(saved, selected?.id)
                    if (accepted) workspaceRevision = store.workspaceRevision
                    // A verified workspace is now selected, so the sheet has done its job.
                    if (accepted && selected != null) { showSetup = false; showCreateTeam = false }
                    accepted
                }
            }, { if (current()) auth.signOut(NuphosApi.Failure.Unauthorized.message) }, auth.workspaceWriteReview, setupStrings)
    }
    DisposableEffect(setup) { onDispose { setup.close() } }
    // Invitations to a team, answered here; an accepted one selects its team, as joining from the setup sheet does.
    val invitations = remember(store, auth.generation, auth.token, AiAccess.revision, setupEpoch) {
        val accountGeneration = auth.generation
        val token = auth.token.orEmpty()
        val access = AiAccess.bind(token)
        // Invitations belong to the account, so a team created or joined from the setup sheet must not end them.
        val current = { auth.generation == accountGeneration && auth.token == token && auth.user?.id == user.id && access() }
        InvitationsStore(InvitationsApi(token), WorkspaceApi(token), setupScope, current,
            { saved, selected ->
                if (!current()) false else {
                    val accepted = store.acceptMemberships(saved, selected?.id)
                    if (accepted && selected != null) { showInvitations = false; showSetup = false; showCreateTeam = false }
                    accepted
                }
            }, { if (current()) auth.signOut(NuphosApi.Failure.Unauthorized.message) }, setupStrings)
    }
    DisposableEffect(invitations) { onDispose { invitations.close() } }
    LaunchedEffect(store.workspaceRevision, auth.generation, auth.token, AiAccess.revision) {
        if (!setup.isSourceCurrent()) {
            setup.close()
            showSetup = false
            showCreateTeam = false
            if (auth.aiAllowed && auth.user?.id == user.id) setupEpoch++
        }
    }


    // The workspace's open questions, polled while in the foreground as Desktop's badge is.
    val inbox = remember(store, store.selectedTeam?.id, store.workspaceRevision, AiAccess.revision) { store.openQuestions() }
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    // An invitation can arrive while the app is open, so Home looks again each time it is shown.
    LaunchedEffect(invitations, lifecycle) {
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.RESUMED) { invitations.refresh() }
    }
    LaunchedEffect(inbox, lifecycle) {
        if (inbox == null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.RESUMED) {
            while (true) {
                inbox.refresh()
                delay(15_000)
            }
        }
    }

    // While no runtime is usable and a Box is on its way, Home reads the runtimes again every 3 s on any tab,
    // as iOS's poll does (#5538): a Box coming up or its host coming back then shows without leaving. With no
    // Box on its way or a usable runtime, the store reads no runtimes here.
    LaunchedEffect(store, store.selectedTeam?.id, store.workspaceRevision, lifecycle) {
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.RESUMED) {
            while (true) {
                delay(3_000)
                store.pollRuntimes()
            }
        }
    }

    fun selectPage(destination: HomePage) {
        // Read `page` state rather than the captured `current` val: HomeNavigationBar can retain
        // a click handler across recompositions where `current` would be stale.
        if (destination == HomePage.fromRoute(page)) return
        page = destination.route
        // As iOS, an open Board belongs to its tab.
        if (nav.currentDestination?.route == BOARD_ROUTE) nav.popBackStack("home", false)
    }

    val readsBoards = current == HomePage.Boards && listVisible
    LaunchedEffect(boards, readsBoards) { if (readsBoards) boards?.refresh() }

    val unreadTasks = remember(store.conversations, store.bots, store.selectedTeam?.id, selectedSessionId) {
        store.unreadTaskCount(readingSessionId = selectedSessionId)
    }
    val inboxCount = inbox?.waiting?.size ?: 0
    val profileLabel = stringResource(R.string.home_toolbar_account)
    val switchTeamLabel = stringResource(R.string.home_toolbar_switch_team)
    // The Bots and Tasks lists sit on the surface, as on iOS.
    val canvas = if (current == HomePage.Chats || current == HomePage.Agent) MaterialTheme.colorScheme.surface else MaterialTheme.colorScheme.background
    Scaffold(
        containerColor = canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        bottomBar = {
            HomeNavigationBar(current, unreadTasks, inboxCount, ::selectPage)
        },
        topBar = {
            // The Inbox's question is a page of its own, with its own bar, as iOS pushes it over this one.
            if (!(current == HomePage.Inbox && inboxDetail)) TopAppBar(
                title = {
                    if (store.teams.isNotEmpty()) {
                        HomeTeamSwitcherCapsule(
                            team = store.selectedTeam,
                            contentDescription = switchTeamLabel,
                            onClick = { toolbarFocus.clearFocus(); showWorkspacePicker = true },
                        )
                    } else if (unavailablePage) {
                        Text(stringResource(R.string.shell_page_unavailable))
                    }
                    // Without a team, no title: iOS names no tab above its list (HomeView.swift `.navigationTitle("")`).
                },
                expandedHeight = HomeChromeMetrics.TOP_BAR_HEIGHT.dp,
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = canvas,
                    scrolledContainerColor = canvas,
                    titleContentColor = MaterialTheme.colorScheme.onSurface,
                    actionIconContentColor = MaterialTheme.colorScheme.onSurface,
                ),
                actions = {
                    // "+" follows its tab (#5825), as on iOS: Tasks makes a Task at once; elsewhere a menu,
                    // with New Group Chat once there is a chat or a Bot, and New Task only on Inbox and Boards.
                    val createsTask = current == HomePage.Agent
                    // iOS groups the three in one 44pt glass capsule, each a 36 by 44 frame (HomeView.swift `homeActions`).
                    HomeActionsCapsule {
                        Box {
                            HomeActionItem(
                                onClick = { toolbarFocus.clearFocus(); if (createsTask) showNewTask = true else showCreateMenu = true },
                                enabled = canCreate,
                                contentDescription = stringResource(if (createsTask) R.string.home_toolbar_new_task else R.string.home_toolbar_create),
                                tag = "home-create",
                            ) {
                                Icon(painterResource(R.drawable.home_toolbar_plus), contentDescription = null,
                                    modifier = Modifier.size(HomeChromeMetrics.ACTION_ICON_SIZE.dp))
                            }
                            NuphosMenu(expanded = showCreateMenu && canCreate && !createsTask, onDismissRequest = { showCreateMenu = false }) {
                                NuphosMenuItem(
                                    text = stringResource(R.string.home_toolbar_new_bot),
                                    leadingIcon = { Icon(painterResource(R.drawable.home_tab_bots), null, tint = it) },
                                    // Like New Task, it asks for a runtime when the remembered one is unavailable (#3947).
                                    onClick = { if (canCreate && !store.creatingBot) { showCreateMenu = false; showNewBot = true } },
                                    enabled = canCreate && !store.creatingBot,
                                )
                                if (store.botsList.isNotEmpty()) NuphosMenuItem(
                                    text = stringResource(R.string.chats_new_group_chat),
                                    leadingIcon = { Icon(painterResource(R.drawable.home_lucide_users), null, tint = it) },
                                    onClick = { if (canCreate) { showCreateMenu = false; showNewGroupChat = true } },
                                    enabled = canCreate,
                                )
                                if (current == HomePage.Inbox || current == HomePage.Boards) NuphosMenuItem(
                                    text = stringResource(R.string.home_toolbar_new_task),
                                    leadingIcon = { Icon(painterResource(R.drawable.home_tab_tasks), null, tint = it) },
                                    onClick = { if (canCreate) { showCreateMenu = false; showNewTask = true } },
                                    enabled = canCreate,
                                )
                            }
                        }
                        HomeActionItem(
                            onClick = { toolbarFocus.clearFocus(); showRuntimes = true },
                            contentDescription = stringResource(R.string.home_toolbar_runtimes),
                            tag = "home-runtimes",
                        ) {
                            Icon(painterResource(R.drawable.home_toolbar_monitor), contentDescription = null,
                                modifier = Modifier.size(HomeChromeMetrics.ACTION_ICON_SIZE.dp))
                        }
                        HomeActionItem(
                            onClick = { toolbarFocus.clearFocus(); showProfile = true },
                            contentDescription = profileLabel,
                            tag = "home-account",
                        ) {
                            NuphosAvatar(user, size = HomeChromeMetrics.ACCOUNT_AVATAR_SIZE.dp,
                                modifier = Modifier.testTag("home-account-avatar"))
                        }
                    }
                    // TopAppBar keeps a 4dp end inset; 12dp more makes the 16dp outer margin.
                    Spacer(Modifier.width((HomeChromeMetrics.TOP_BAR_HORIZONTAL_MARGIN - 4).dp))
                },
            )
        },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .consumeWindowInsets(padding),
        ) {
            InvitationsBanner(invitations) { showInvitations = true }
            if (store.selectedTeam == null && store.teamsPhase == AgentStore.Phase.Loaded && current == HomePage.Inbox) {
                // As iOS's Inbox: its own setup page, not the shared prompt.
                Box(Modifier.fillMaxWidth().weight(1f)) {
                    ai.nuphos.android.ui.inbox.InboxNoTeam(onSetup = { showSetup = true })
                }
            } else if (store.selectedTeam == null && store.teamsPhase == AgentStore.Phase.Loaded && current == HomePage.Boards) {
                Box(Modifier.fillMaxWidth().weight(1f)) {
                    SetupEmptyState(stringResource(R.string.shell_inbox_no_team_title), stringResource(R.string.boards_no_team),
                        stringResource(R.string.shell_set_up_workspace), { showSetup = true }, tag = "boards.no-team")
                }
            } else if (store.selectedTeam == null && store.teamsPhase == AgentStore.Phase.Loaded) {
                // As iOS's AgentPage: the shared setup empty state, centred on the canvas.
                Box(Modifier.fillMaxWidth().weight(1f).background(MaterialTheme.colorScheme.background)) {
                    SetupEmptyState(stringResource(R.string.shell_no_team_title),
                        stringResource(R.string.shell_no_team_body), stringResource(R.string.shell_set_up_workspace),
                        { showSetup = true }, tag = "home.no-team")
                }
            } else if (unavailablePage) {
                Column(Modifier.weight(1f).fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.Center) {
                    Text(stringResource(R.string.shell_page_gone), style = MaterialTheme.typography.titleMedium)
                    Button(onClick = { page = HomePage.Agent.route }, modifier = Modifier.padding(top = 16.dp)) { Text(stringResource(R.string.shell_back_to_tasks)) }
                }
            } else {
                AnimatedContent(current, modifier = Modifier.weight(1f), label = "page") { dest ->
                    when (dest) {
                        HomePage.Chats -> ai.nuphos.android.ui.chats.ChatsPage(nav, selectedSessionId, active = listVisible)
                        HomePage.Agent -> CompositionLocalProvider(LocalNewTaskRequest provides { showNewTask = true }) {
                            AgentPage(nav = nav, selectedSessionId = selectedSessionId)
                        }
                        HomePage.Inbox -> {
                            val consent = AiAccess.revision
                            val team = store.selectedTeam?.id
                            ai.nuphos.android.ui.inbox.InboxPage(inbox, nav, allowed = {
                                AiAccess.revision == consent && store.selectedTeam?.id == team && auth.aiAllowed
                            }, onDetail = { inboxDetail = it })
                        }
                        HomePage.Boards -> TeamBoardsPage(boards, canEdit = store.selectedTeam?.canEdit == true, wide = wide,
                            selectedId = selectedBoardId, detailEmpty = detailEmpty) { id ->
                            // Beside the list, another Board takes the open one's place.
                            nav.navigate("board/${android.net.Uri.encode(id)}") { popUpTo("home"); launchSingleTop = true }
                        }
                    }
                }
            }
        }
    }
    // The Account page's Members row and the switcher's Team members open this page, with the same rule.
    val membersTeam = store.selectedTeam?.takeIf { auth.aiAllowed }
    val membersPage: (@Composable (onLeft: () -> Unit) -> Unit)? = membersTeam?.let { team ->
        @Composable { onLeft: () -> Unit -> ai.nuphos.android.ui.members.TeamMembersHost(store, team, user, onLeft) }
    }
    // Closing the members page reads the teams again, as iOS's `onDismiss: { await store.loadTeams() }`, so a rename
    // or role change reaches the switcher.
    val reloadTeams: () -> Unit = { store.workScope.launch { store.loadTeamsOrSignOut(auth) } }
    val workspacePicker: @Composable (back: () -> Unit, onMembers: (() -> Unit)?) -> Unit = { back, onMembers ->
        WorkspacePickerContent(
            teams = store.teams,
            selectedId = store.selectedTeam?.id,
            onSelect = { team ->
                setup.close()
                showSetup = false
                if (store.selectedTeam?.id != team.id) nav.popBackStack("home", false)
                store.select(team)
                back()
            },
            onCreate = {
                back()
                showProfile = false
                setup.close()
                showSetup = false
                showCreateTeam = true
            },
            onMembers = onMembers,
        )
    }
    if (showNewBot) CreateBotDialog(nav, requireCurrentRuntime = true) { showNewBot = false }
    // The new chat opens on Bots, where it is listed.
    if (showNewGroupChat && auth.aiAllowed) ai.nuphos.android.ui.chats.NewGroupChatSheet(onCreated = { chat ->
        showNewGroupChat = false
        selectPage(HomePage.Chats)
        nav.navigate("channel/${android.net.Uri.encode(chat)}") { launchSingleTop = true }
    }) { showNewGroupChat = false }
    if (showNewTask && auth.aiAllowed) NewTaskSheet(nav, voiceRequest = sheetVoice) { showNewTask = false; sheetVoice = 0 }
    if (showWorkspacePicker) {
        // iOS's `.presentationDragIndicator(.visible)`: a 36 by 5 grabber, its middle 7dp under the sheet's edge.
        ModalBottomSheet(onDismissRequest = { showWorkspacePicker = false }, dragHandle = {
            Box(Modifier.height(14.dp).wrapContentHeight(unbounded = true)) { BottomSheetDefaults.DragHandle(width = 36.dp, height = 5.dp) }
        }) {
            workspacePicker({ showWorkspacePicker = false }, if (membersPage != null) ({
                showWorkspacePicker = false
                showTeamMembers = true
            }) else null)
        }
    }
    if (showRuntimes) {
        var addingComputer by remember { mutableStateOf(false) }
        // iOS's plain `.sheet` on the canvas: no grabber, starting right under the status bar.
        ModalBottomSheet(onDismissRequest = { showRuntimes = false; store.refreshRuntimes() }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            modifier = Modifier.statusBarsPadding(), dragHandle = null, containerColor = MaterialTheme.colorScheme.background) {
            // The inline bar (HomeView.swift, RuntimesPage.swift): the title centred, 17 semibold, Close (`x`) as the
            // cancellation action and Add computer (`plus`) as the primary action, both 16dp Lucide glyphs.
            Box(Modifier.fillMaxWidth().height(ai.nuphos.android.ui.agent.ArchivedListMetrics.BAR.dp)
                .padding(top = ai.nuphos.android.ui.agent.ArchivedListMetrics.BAR_TOP.dp).padding(horizontal = 14.dp),
                contentAlignment = Alignment.Center) {
                IconButton(onClick = { showRuntimes = false; store.refreshRuntimes() }, modifier = Modifier.align(Alignment.CenterStart).testTag("home-runtimes-close")) {
                    Icon(painterResource(R.drawable.dock_lucide_x), stringResource(R.string.home_toolbar_close_workspace), Modifier.size(16.dp))
                }
                Text(stringResource(R.string.home_toolbar_runtimes), style = IosText.headline, color = MaterialTheme.colorScheme.primary,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = ai.nuphos.android.ui.agent.ArchivedListMetrics.TITLE_CLEARANCE.dp))
                // As iOS: only with a team, and here only where the connect flow can open.
                if (store.selectedTeam != null && auth.aiAllowed) {
                    IconButton(onClick = { addingComputer = true }, modifier = Modifier.align(Alignment.CenterEnd).testTag("home-runtimes-add")) {
                        Icon(painterResource(R.drawable.dock_lucide_plus), stringResource(R.string.home_toolbar_add_computer), Modifier.size(16.dp))
                    }
                }
            }
            ai.nuphos.android.ui.agent.RuntimesPage(connecting = addingComputer, onConnectDone = { addingComputer = false })
        }
    }
    if (showInvitations) InvitationsSheet(invitations) { showInvitations = false }
    if (showSetup) WorkspaceSetupSheet(setup, invitations) { showSetup = false }
    if (showCreateTeam) CreateTeamSheet(setup) { showCreateTeam = false }
    if (showTeamMembers && membersPage != null) {
        // From the toolbar's switcher: the Account page's Team members page, in its own sheet.
        AccountSheet({ showTeamMembers = false; reloadTeams() }) { close ->
            PushedPage(stringResource(R.string.members_title), close, root = true,
                titleTag = "members-title", backTag = "members-close", closeLabel = stringResource(R.string.shell_close)) {
                membersPage(close)
            }
        }
    }
    if (showProfile) {
        ProfileSheet(
            user = user,
            onDismiss = { showProfile = false },
            showIntegrations = true,
            workspaceName = store.selectedTeam?.name,
            teamId = store.selectedTeam?.id,
            workspacePicker = workspacePicker,
            membersPage = membersPage,
            onMembersClosed = reloadTeams,
        )
    }
}

/**
 * iOS `HomeView.swift` and `TeamPickerView.swift` measures for the Home shell top/bottom chrome,
 * shared between the UI and parity device tests.
 */
internal object HomeChromeMetrics {
    const val TOP_BAR_HORIZONTAL_MARGIN = 16
    /** The 44pt glass capsules plus a 4dp gap above and below, so they sit right under the status bar as on iOS. */
    const val TOP_BAR_HEIGHT = 52
    /** iOS sizes the glass capsules by their 44pt content frames. */
    const val TEAM_CAPSULE_HEIGHT = 44
    /** `homeActions`: each of +, monitor and Account is a 36 by 44 frame. */
    const val ACTION_ITEM_WIDTH = 36
    const val ACTION_ITEM_HEIGHT = 44
    /** `.padding(.horizontal, 4)` inside the actions capsule. */
    const val ACTIONS_CAPSULE_PADDING = 4
    /** The floating tab capsule: 4 tabs of 88 + 4dp padding each side = 360dp wide, 60dp tall; narrower screens share what there is. */
    const val TAB_BAR_WIDTH = 360
    const val TAB_BAR_MARGIN = 12
    const val TAB_BAR_HEIGHT = 60
    const val TAB_BAR_PADDING = 4
    /** Tab labels are 10pt on the iOS 26 tab bar. */
    const val TAB_LABEL_SIZE = 10
    const val TAB_ICON_LABEL_SPACING = 2
    const val TEAM_CAPSULE_START_WITH_AVATAR = 8
    const val TEAM_CAPSULE_START_NO_AVATAR = 12
    const val TEAM_CAPSULE_END_PADDING = 12
    const val TEAM_AVATAR_SIZE = 24
    const val TEAM_CAPSULE_SPACING = 6
    const val TEAM_CHEVRON_SIZE = 14
    const val ACTION_ICON_SIZE = 16
    const val ACCOUNT_AVATAR_SIZE = 24
    const val TAB_ICON_SIZE = 24
}

/** Its argument is not "id", which names the open conversation to the lists. */
private const val BOARD_ROUTE = "board/{boardId}"

private val HOME_TABS = listOf(HomePage.Chats, HomePage.Agent, HomePage.Inbox, HomePage.Boards)

@get:DrawableRes
private val HomePage.tabIconRes: Int
    get() = when (this) {
        HomePage.Chats -> R.drawable.home_tab_bots
        HomePage.Agent -> R.drawable.home_tab_tasks
        HomePage.Inbox -> R.drawable.home_tab_inbox
        HomePage.Boards -> R.drawable.home_tab_boards
    }

@Composable
private fun HomeTeamSwitcherCapsule(
    team: Team?,
    contentDescription: String,
    onClick: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    // Keep a 48dp minimum touch target around the 44dp capsule, matching iOS's 24pt TeamAvatar + 6pt spacing + 15pt semibold + 14pt chevron.
    Box(
        modifier = Modifier
            .padding(end = 8.dp)
            .heightIn(min = 48.dp)
            .testTag("home-workspace-picker")
            .semantics { this.contentDescription = contentDescription }
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                role = Role.Button,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier
                .height(HomeChromeMetrics.TEAM_CAPSULE_HEIGHT.dp)
                .homeGlassShadow()
                .clip(CircleShape)
                .indication(interactionSource, ripple())
                .testTag("home-team-capsule"),
            shape = CircleShape,
            color = IosColor.raised,
            contentColor = MaterialTheme.colorScheme.onSurface,
            border = homeGlassRim(),
        ) {
            Row(
                modifier = Modifier.padding(
                    start = if (team != null) HomeChromeMetrics.TEAM_CAPSULE_START_WITH_AVATAR.dp
                        else HomeChromeMetrics.TEAM_CAPSULE_START_NO_AVATAR.dp,
                    end = HomeChromeMetrics.TEAM_CAPSULE_END_PADDING.dp,
                ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(HomeChromeMetrics.TEAM_CAPSULE_SPACING.dp),
            ) {
                if (team != null) {
                    TeamAvatar(team, HomeChromeMetrics.TEAM_AVATAR_SIZE.dp, tag = "home-team-avatar")
                } else {
                    Icon(
                        painterResource(R.drawable.home_lucide_users),
                        contentDescription = null,
                        modifier = Modifier.size(HomeChromeMetrics.ACTION_ICON_SIZE.dp),
                        tint = MaterialTheme.colorScheme.onSurface,
                    )
                }
                Text(
                    text = team?.name ?: stringResource(R.string.home_toolbar_choose_team),
                    maxLines = 1,
                    style = IosText.subheadline,
                    fontWeight = FontWeight.SemiBold,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Icon(
                    painterResource(R.drawable.home_toolbar_chevron_down),
                    contentDescription = null,
                    modifier = Modifier.size(HomeChromeMetrics.TEAM_CHEVRON_SIZE.dp),
                    tint = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

/** The 1dp light rim on iOS 26's Liquid Glass edge: white in light mode, 16% white over the raised fill in dark. */
@Composable
private fun homeGlassRim(): BorderStroke =
    BorderStroke(1.dp, if (LocalDarkTheme.current) Color.White.copy(alpha = 0.16f) else Color.White)

/** The raised fill and soft drop shadow standing in for iOS 26's Liquid Glass capsules. */
private fun Modifier.homeGlassShadow(): Modifier = shadow(
    elevation = 8.dp,
    shape = CircleShape,
    ambientColor = Color.Black.copy(alpha = 0.08f),
    spotColor = Color.Black.copy(alpha = 0.12f),
)

/** iOS `homeActions` in one glass capsule: 44dp tall, 4dp horizontal padding. */
@Composable
private fun HomeActionsCapsule(content: @Composable () -> Unit) {
    Surface(
        modifier = Modifier
            .height(HomeChromeMetrics.ACTION_ITEM_HEIGHT.dp)
            .homeGlassShadow()
            .testTag("home-actions-capsule"),
        shape = CircleShape,
        color = IosColor.raised,
        contentColor = MaterialTheme.colorScheme.onSurface,
        border = homeGlassRim(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = HomeChromeMetrics.ACTIONS_CAPSULE_PADDING.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) { content() }
    }
}

/** One 36 by 44 frame in the actions capsule, as iOS `.frame(width: 36, height: 44)`. */
@Composable
private fun HomeActionItem(
    onClick: () -> Unit,
    contentDescription: String,
    tag: String,
    enabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    val tint = MaterialTheme.colorScheme.onSurface
    Box(
        modifier = Modifier
            .size(HomeChromeMetrics.ACTION_ITEM_WIDTH.dp, HomeChromeMetrics.ACTION_ITEM_HEIGHT.dp)
            .clip(CircleShape)
            .testTag(tag)
            .semantics { this.contentDescription = contentDescription }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(LocalContentColor provides if (enabled) tint else tint.copy(alpha = 0.38f)) {
            content()
        }
    }
}

@Composable
private fun HomeTabIcon(
    destination: HomePage,
    unreadTasks: Int,
    inboxCount: Int,
) {
    val count = when (destination) {
        HomePage.Agent -> unreadTasks
        HomePage.Inbox -> inboxCount
        HomePage.Chats, HomePage.Boards -> 0
    }
    val badgeTag = if (destination == HomePage.Agent) "tasks-badge" else "inbox-badge"
    val badgeDescription = when {
        destination == HomePage.Agent && count > 0 -> stringResource(R.string.shell_tasks_badge, count)
        destination == HomePage.Inbox && count > 0 -> stringResource(R.string.shell_inbox_badge, count)
        else -> null
    }
    BadgedBox(
        badge = {
            if (count > 0 && badgeDescription != null) {
                Badge(
                    modifier = Modifier
                        .testTag(badgeTag)
                        .semantics { contentDescription = badgeDescription },
                    containerColor = MaterialTheme.colorScheme.error,
                    contentColor = MaterialTheme.colorScheme.onError,
                ) {
                    Text(
                        text = "$count",
                        style = IosText.caption2,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
        },
    ) {
        Icon(
            painterResource(destination.tabIconRes),
            contentDescription = null,
            modifier = Modifier.size(HomeChromeMetrics.TAB_ICON_SIZE.dp),
        )
    }
}

@Composable
private fun HomeTabLabel(destination: HomePage, selected: Boolean) {
    // The onboarding tour's tab name, which can be shorter than the page title (French).
    Text(
        text = stringResource(if (destination == HomePage.Inbox) R.string.onboarding_app_tab_inbox else destination.label),
        fontSize = HomeChromeMetrics.TAB_LABEL_SIZE.sp,
        lineHeight = (HomeChromeMetrics.TAB_LABEL_SIZE + 2).sp,
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
    )
}

/**
 * iOS 26's floating tab bar: a raised capsule up to 360 by 60 centred above the system navigation bar,
 * its tabs equally wide, the selected one on a full-height pill.
 */
@Composable
private fun HomeNavigationBar(
    current: HomePage,
    unreadTasks: Int,
    inboxCount: Int,
    onSelect: (HomePage) -> Unit,
) {
    val selectedPill = MaterialTheme.colorScheme.onSurface.copy(alpha = if (LocalDarkTheme.current) 0.16f else 0.08f)
    Box(
        Modifier
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.navigationBars)
            .padding(top = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier
                .padding(horizontal = HomeChromeMetrics.TAB_BAR_MARGIN.dp)
                .widthIn(max = HomeChromeMetrics.TAB_BAR_WIDTH.dp)
                .fillMaxWidth()
                .height(HomeChromeMetrics.TAB_BAR_HEIGHT.dp)
                .homeGlassShadow()
                .testTag("home-navigation-bar"),
            shape = CircleShape,
            color = IosColor.raised,
            border = homeGlassRim(),
        ) {
            Row(
                Modifier
                    .padding(HomeChromeMetrics.TAB_BAR_PADDING.dp)
                    .selectableGroup(),
            ) {
                HOME_TABS.forEach { destination ->
                    val selected = current == destination
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .clip(CircleShape)
                            .background(if (selected) selectedPill else Color.Transparent)
                            .selectable(selected = selected, role = Role.Tab, onClick = { onSelect(destination) })
                            .testTag("home-tab-${destination.route}"),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(HomeChromeMetrics.TAB_ICON_LABEL_SPACING.dp, Alignment.CenterVertically),
                    ) {
                        // iOS 26 draws every tab in the label colour; only the pill and weight mark the selected one.
                        CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
                            HomeTabIcon(destination, unreadTasks, inboxCount)
                            HomeTabLabel(destination, selected)
                        }
                    }
                }
            }
        }
    }
}

/** The page name shown on screen; [HomePage.title] stays the English identifier. */
@get:StringRes
internal val HomePage.label: Int get() = when (this) {
    HomePage.Chats -> R.string.shell_page_bots
    HomePage.Agent -> R.string.page_agent
    HomePage.Inbox -> R.string.shell_page_inbox
    HomePage.Boards -> R.string.boards_title
}

@OptIn(androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi::class)
@Composable
internal fun AdaptiveHomePanes(
    wide: Boolean,
    showingDetail: Boolean,
    listPane: @Composable () -> Unit,
    detailPane: @Composable () -> Unit,
) {
    val directive = calculatePaneScaffoldDirective(currentWindowAdaptiveInfoV2()).copy(
        maxHorizontalPartitions = if (wide) 2 else 1,
        horizontalPartitionSpacerSize = 1.dp,
        defaultPanePreferredWidth = 320.dp,
    )
    val panes = ThreePaneScaffoldValue(
        primary = if (wide || showingDetail) PaneAdaptedValue.Expanded else PaneAdaptedValue.Hidden,
        secondary = if (wide || !showingDetail) PaneAdaptedValue.Expanded else PaneAdaptedValue.Hidden,
        tertiary = PaneAdaptedValue.Hidden,
    )
    // Keep the single NavHost composed even when its pane is hidden.
    ListDetailPaneScaffold(directive = directive, value = panes,
        listPane = { listPane() }, detailPane = { detailPane() })
}
