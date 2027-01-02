package ai.nuphos.android.session

import kotlinx.coroutines.CancellationException
import java.time.Instant
import ai.nuphos.android.R
import kotlinx.coroutines.ensureActive

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.first
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.data.BotActions
import ai.nuphos.android.data.ChannelMentionsApi
import ai.nuphos.android.data.ConversationReadApi
import ai.nuphos.android.data.ConversationActions
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.BotFaces
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.botsList
import ai.nuphos.android.model.ConversationScope
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.PermissionMode
import ai.nuphos.android.model.Team
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import ai.nuphos.android.model.CredentialDraft
import ai.nuphos.android.vault.TeamKeys

class AgentStore(
    private val token: String,
    context: Context,
    private val launchLists: LaunchLists = LaunchLists.preferences(context),
    private val launchChats: LaunchChats = LaunchChats.cache(context),
    /** Whose permission pick this reads and keeps. */
    accountId: String = "",
) {
    enum class Phase { Idle, Loading, Loaded, Failed }

    val pageSize = 30
    private val strings = context.resources
    /** Where Bot share shortcuts live (#5751). */
    private val shortcutContext: Context = context.applicationContext ?: context
    private val prefs = context.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)
    private val permissionPick = PermissionPick(prefs, accountId)

    var teams: List<Team> by mutableStateOf(emptyList())
        private set
    var teamsPhase: Phase by mutableStateOf(Phase.Idle)
        private set
    var workspaceRevision by mutableStateOf(0L)
        private set
    private var disposed = false
    private var membershipRequest = 0L
    var selectedTeam: Team? by mutableStateOf(null)
        internal set // Fixture builds (benchmarks) pick a synthetic team; shipping code goes through [select].

    var conversations: List<AgentConversation> by mutableStateOf(emptyList())
        private set
    var phase: Phase by mutableStateOf(Phase.Idle)
        private set
    var phaseError: String? by mutableStateOf(null)
        private set
    var isLoadingMore by mutableStateOf(false)
        private set
    var hasMore by mutableStateOf(false)
        private set
    private var nextCursor: String? = null
    private var nextScope = ConversationScope.Mine
    private val historyObservations = mutableMapOf<Pair<String, String>, HistoryStatus.Observation>()
    var historyRevision by mutableStateOf(0)
        private set
    private fun observeHistory(rows: List<AgentConversation>, teamId: String, observedAt: Double) {
        rows.forEach { row ->
            val key = (row.teamId ?: teamId) to row.sessionId
            val next = HistoryStatus.observe(row, observedAt)
            if (historyObservations[key]?.accepts(next) != false) historyObservations[key] = next
        }
        historyRevision++
    }
    /** Reads `historyRevision` so a row redraws when a fresh observation arrives with otherwise identical data. */
    fun historyObservation(row: AgentConversation): HistoryStatus.Observation? {
        historyRevision
        return historyObservations[(row.teamId ?: selectedTeam?.id.orEmpty()) to row.sessionId]
    }
    enum class TaskState { Waiting, Running, Idle }
    /** What a Task is doing: its runtime's word while seen lately, the run its row reported otherwise. */
    fun taskState(row: AgentConversation, now: Double = RuntimeObservation.now()): TaskState {
        if (row.isWaiting) return TaskState.Waiting
        val observed = historyObservation(row)?.takeIf { it.runtime.fresh(now) }
        val running = if (observed != null) observed.label(now) == HistoryStatus.Indicator.Running
            else row.activeRun != null && row.activeRun != JsonValue.Null
        return if (running) TaskState.Running else TaskState.Idle
    }
    /** The Tasks a session dispatched: waiting, then running, then idle, newest first within each. */
    fun tasks(under: String, teamId: String): List<AgentConversation> {
        val now = RuntimeObservation.now()
        return conversations.filter { it.parentSessionId == under && (it.teamId == null || it.teamId == teamId) }
            .sortedWith(compareBy<AgentConversation> { taskState(it, now).ordinal }.thenByDescending { it.lastActiveAt })
    }
    suspend fun markRead(teamId: String, sessionId: String, seq: Long) = ConversationReadApi.mark(token, teamId, sessionId, seq)
    /** A file group a question's body cites, with fresh links. Team-scoped, so any member who sees the question can read it. */
    suspend fun transferGroup(teamId: String, groupId: String) = TransferDownloads.group(token, teamId, groupId)
    fun applyRead(teamId: String, sessionId: String, seq: Long, state: ConversationReadApi.State) {
        if (!hasAiAccess() || selectedTeam?.id != teamId) return
        fun merged(rows: List<AgentConversation>) = rows.map { row ->
            if ((row.teamId ?: teamId) == teamId && row.sessionId == sessionId) HistoryStatus.mergeRead(row, seq, state.activitySeq, state.readSeq) else row
        }
        conversations = merged(conversations)
        bots = merged(bots)
    }

    private val refreshRequests = HistoryRefresh()
    val isRefreshing get() = refreshRequests.running
    /** A newer [reload] drops what [loadMore] has in flight, so the list has to be able to see both. */
    var isReloading by mutableStateOf(false)
        private set

    /** Work belongs to the store, rather than to the current composition. */
    fun refresh() {
        if (disposed || !hasAiAccess() || isRefreshing) return
        // Unlike a list poll, a refresh reads runtimes again: one added elsewhere replaces the prompt.
        if (selectedTeam != null) refreshRuntimes()
        refreshRequests.start(storeScope) {
            if (selectedTeam == null) loadTeams()
            else kotlinx.coroutines.coroutineScope {
                // A list opened from the device keeps its team while the memberships could not be read.
                if (teamsPhase == Phase.Failed) launch { loadTeams() }
                // First, so the list read below finds the archived rows already being read.
                launch { loadArchived() }
                launch { reload() }
                launch { loadChannels() }
            }
        }
    }

    // MARK: Archived (iOS #4993)

    /** The user's own archived conversations, the most recently archived first. */
    var archived by mutableStateOf<List<AgentConversation>>(emptyList())
        private set
    var archivedFailed by mutableStateOf(false)
        private set
    /** Whether the read that failed was a next page, so Retry repeats that read. */
    var archivedFailedMore by mutableStateOf(false)
        private set
    var archivedLoading by mutableStateOf(false)
        private set
    private var archivedCursor by mutableStateOf<String?>(null)
    val archivedHasMore get() = archivedCursor != null
    private var archivedGeneration = 0
    private var archivedTeam: String? = null

    private fun clearArchived() {
        archivedGeneration++
        archivedTeam = null
        archived = emptyList()
        archivedFailed = false
        archivedFailedMore = false
        archivedLoading = false
        archivedCursor = null
    }

    /** The first page again, or the next one. A failed read keeps the rows already shown. */
    suspend fun loadArchived(more: Boolean = false) {
        if (disposed || !hasAiAccess()) return
        val team = selectedTeam?.id ?: return
        if (more && (archivedLoading || archivedTeam != team)) return
        if (archivedTeam != team) clearArchived()
        archivedTeam = team
        val generation = if (more) archivedGeneration else ++archivedGeneration
        val workspace = workspaceRevision
        fun current() = !disposed && hasAiAccess() && selectedTeam?.id == team && workspaceRevision == workspace && generation == archivedGeneration
        archivedLoading = true
        try {
            val page = NuphosApi.conversations(
                token = token,
                teamId = team,
                cursor = if (more) archivedCursor else null,
                limit = pageSize,
                scope = ConversationScope.Mine,
                archived = true,
            )
            if (!current()) return
            archived = ArchivedList.merge(archived, page.rows, team, more)
            archivedCursor = if (page.hasMore) page.nextCursor else null
            archivedFailed = false
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            if (current()) {
                archivedFailed = true
                archivedFailedMore = more
            }
        } finally {
            if (generation == archivedGeneration) archivedLoading = false
        }
    }

    fun refreshOnResume() {
        if (disposed || !hasAiAccess() || selectedTeam == null) return
        // A read started before leaving may predate changes made on another client.
        refreshRequests.invalidate()
        refresh()
    }

    // MARK: Runtimes: whether the workspace has any, for the first-runtime prompt.
    /** Null until a listing for this workspace answers. A failed one says nothing, so the last answer stays. */
    var hasRuntimes by mutableStateOf<Boolean?>(null)
        private set
    var creationRuntimes by mutableStateOf<List<ai.nuphos.android.data.AgentRuntime>?>(null)
        private set
    /** The label of a Box that is still coming up while the workspace has no runtime. */
    var startingBox by mutableStateOf<String?>(null)
        private set
    val hasSelectableRuntimes get() = creationRuntimes?.any { it.selectable }
    private var runtimesGeneration = 0
    private var runtimesListedFor: Long? = null
    private var runtimesListing: kotlinx.coroutines.Job? = null
    /** The workspace's devices as Home's refresh last read them, for whether a Box is on its way. Null until read. */
    var agentDevices by mutableStateOf<List<ai.nuphos.android.data.RuntimeDevice>?>(null)
        private set
    /** The last read of the devices failed, so a Bot's chat stops waiting on it to tell a paused computer from an offline one. */
    var agentDevicesFailed by mutableStateOf(false)
        private set
    private var devicesListing: kotlinx.coroutines.Job? = null

    fun refreshRuntimes() = listRuntimes(force = true)
    /**
     * A Bot's chat reads the runtimes and devices again whenever its Bot's presence changes, for whether its computer is a paused Box, as iOS
     * (ChannelView.swift:210-214); a signed-out agent's chat, for whether the viewer manages its computer.
     */
    fun refreshRuntimeDevices() {
        if (runtimesListing?.isActive == true) return
        listRuntimes(force = true, devices = true)
    }
    /**
     * Home's periodic refresh, as iOS's poll does: while no runtime is usable and a Box is on its way, the
     * runtimes and devices are read again. A listing still on its way is not started again.
     */
    fun pollRuntimes() {
        if (runtimesListing?.isActive == true || devicesListing?.isActive == true) return
        val reads = RuntimePoll.reads(creationRuntimes, agentDevices)
        if (reads.runtimes) listRuntimes(force = true, devices = true)
        else if (reads.devices) listDevices()
    }
    private fun listDevices() {
        if (disposed || !hasAiAccess()) return
        val team = selectedTeam ?: return
        val workspace = workspaceRevision
        devicesListing = storeScope.launch {
            val devices = try { ai.nuphos.android.data.AgentRuntimeApi(token, team.id).devices(metrics = false) }
                catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
            if (!disposed && selectedTeam?.id == team.id && workspaceRevision == workspace) {
                if (devices != null) agentDevices = devices
                agentDevicesFailed = devices == null
            }
        }
    }
    /** `devices`: read the devices whatever the catalog says, as Home's refresh does while a Box is on its way. */
    private fun listRuntimes(force: Boolean, devices: Boolean = false) {
        if (disposed || !hasAiAccess()) return
        val team = selectedTeam ?: return
        if (!force && runtimesListedFor == workspaceRevision) return
        runtimesListedFor = workspaceRevision
        val generation = ++runtimesGeneration
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        runtimesListing = storeScope.launch {
            val catalog = try { ai.nuphos.android.data.AgentRuntimeApi(token, team.id).catalog() }
                catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
            // An empty workspace may already have a Box on its way, as a new account's free one is.
            val listed = if (!devices && catalog?.isEmpty() != true) null else try {
                ai.nuphos.android.data.AgentRuntimeApi(token, team.id).devices(metrics = false)
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
            val starting = RuntimePoll.startingBox(catalog, listed, startingBox)
            val current = !disposed && hasAiAccess() && AiAccess.revision == consent && selectedTeam?.id == team.id &&
                workspaceRevision == workspace && generation == runtimesGeneration
            // A failed catalog still keeps the devices, so the refresh goes on while a Box is on its way.
            if (current && listed != null) agentDevices = listed
            if (current && (devices || catalog?.isEmpty() == true)) agentDevicesFailed = listed == null
            if (catalog != null && current) {
                hasRuntimes = catalog.isNotEmpty()
                creationRuntimes = catalog
                startingBox = starting
            }
        }
    }

    // MARK: Chats (channels): their own listing, as on iOS and Desktop.
    var channels by mutableStateOf<List<AgentConversation>>(emptyList())
        private set
    var channelsLoaded by mutableStateOf(false)
        private set
    /** The viewer's own Bots, listed by the server rather than found in the loaded history. */
    var bots by mutableStateOf<List<AgentConversation>>(emptyList())
        private set

    /** A word for the Bots list once the screen that had it is gone, as "You left …" after leaving a chat. */
    var notice by mutableStateOf<String?>(null)

    /** The title of one of the viewer's Bots or tasks the store has loaded. */
    fun title(sessionId: String): String? = (bots + conversations).firstOrNull { it.sessionId == sessionId }?.title
    private var channelGeneration = 0

    /** The Bots page: every chat, and each Bot without one yet. */
    val botsList: List<AgentConversation> get() = botsList(channels, bots)

    /**
     * What the Tasks list shows, matching iOS `AgentStore.listedConversations` (#6551):
     * excludes Bots and any thread dispatched by a Bot at any ancestor depth.
     */
    val listedConversations: List<AgentConversation>
        get() = ConversationNesting.listedTasks(conversations, bots)

    /**
     * Unread Tasks for the bottom-bar Tasks badge, matching iOS `AgentStore.unreadTaskCount`:
     * excludes Bots, Bot-dispatched threads, open Inbox questions, archived rows, and the
     * conversation currently open on screen.
     */
    fun unreadTaskCount(readingSessionId: String? = null): Int =
        ConversationNesting.unreadTaskCount(conversations, bots, selectedTeam?.id, readingSessionId)

    /** The Bots the home screen widgets show (#5803): every Bots row with a Bot, no group chat. */
    val widgetBots: List<ai.nuphos.android.widget.BotWidgetSnapshot.Bot>
        get() = selectedTeam?.id?.let { ai.nuphos.android.widget.BotWidgetSnapshot.bots(it, channels, bots, bots + conversations) }.orEmpty()
            // The widget's file outlives the app and shows on the home screen.
            .map { if (TeamKeys.encrypts(it.teamId)) it.copy(name = strings.getString(R.string.chats_bot), lastMessage = null) else it }

    private val botPins = BotPins(
        scope = {
            selectedTeam?.id?.takeIf { !disposed && hasAiAccess() }?.let {
                BotPins.Scope(it, workspaceRevision, AiAccess.revision)
            }
        },
        read = { ai.nuphos.android.data.SidebarFavoritesApi.read(token, it) },
        write = { team, saved -> ai.nuphos.android.data.SidebarFavoritesApi.write(token, team, saved) },
    )
    /** The pins the launch lists kept, so a launch shows the shelf before the first favorites read (#5752). */
    private var cachedPins by mutableStateOf<List<String>?>(null)
    private val pinnedIds: List<String>? get() = botPins.favorites?.entries?.mapNotNull { it.sessionId } ?: cachedPins
    /** Favorites order is independent of activity order. */
    val pins: List<AgentConversation> get() {
        val rows = botsList.associateBy { it.sessionId }
        return pinnedIds.orEmpty().mapNotNull { rows[it] }.distinctBy { it.sessionId }
    }
    val pinActionFailed get() = botPins.failed
    val savingPins get() = botPins.saving
    fun clearPinActionError() = botPins.clearError()
    fun isPinned(row: AgentConversation) = pinnedIds?.contains(row.sessionId) == true
    /** The Bots list rows. A pinned row sits in the pin shelf instead, as on iOS and Desktop. */
    val listedBots: List<AgentConversation> get() = botsList.filterNot(::isPinned)
    suspend fun loadFavorites() = botPins.load()
    suspend fun setPinned(row: AgentConversation, pinned: Boolean) {
        val team = selectedTeam?.id ?: return
        if (row.teamId != null && row.teamId != team) return
        val current = botsList.firstOrNull { it.sessionId == row.sessionId } ?: return
        val label = if (current.isChannel) current.title.ifBlank {
            current.faces?.singleOrNull()?.name?.takeIf { it.isNotBlank() } ?: strings.getString(R.string.chats_untitled_chat)
        } else current.displayTitle
        botPins.setPinned(team, current.sessionId, label, pinned)
    }

    var openingBotId by mutableStateOf<String?>(null)
        private set
    var botChatError by mutableStateOf<String?>(null)
        private set
    /** The Bot [botChatError] is about, so trying again means that Bot and not the last row tapped. */
    var botChatFailedId by mutableStateOf<String?>(null)
        private set
    fun clearBotChatError() { botChatError = null; botChatFailedId = null }
    /** Chats made for a Bot that didn't get added, so trying again doesn't leave another empty chat. */
    private val unfinishedBotChats = mutableMapOf<String, String>()

    /** Makes a Bot's chat, or finishes one that didn't get the Bot added. Null if the workspace moved on. */
    private suspend fun makeBotChat(team: String, botId: String, current: () -> Boolean): String? {
        val chat = unfinishedBotChats[botId] ?: BotActions.createChannel(token, team)
        if (!current()) return null
        unfinishedBotChats[botId] = chat
        BotActions.addBot(token, team, chat, botId)
        if (!current()) return null
        unfinishedBotChats.remove(botId)
        loadChannels()
        return chat.takeIf { current() }
    }

    /** Bot sessions with a read on its way, and how far, so opening a Bot twice sends one. */
    private val botReads = mutableMapOf<String, Long>()

    /**
     * A Bot opens in its chat, so its own session is never on screen. Opening it reads what it had
     * done by then; a later turn still reads as unread, as on Desktop and iOS (#5830).
     */
    private fun botReader(botId: String): () -> Unit {
        val team = selectedTeam?.id
        val row = botRow(botId)
        val target = row?.let { HistoryStatus.sequence(it.activitySeq) }
        return read@{
            if (team == null || row == null || target == null) return@read
            if (disposed || !hasAiAccess() || selectedTeam?.id != team) return@read
            val known = botRow(botId)?.let { HistoryStatus.sequence(it.readSeq) } ?: 0
            if (target <= maxOf(known, botReads[botId] ?: 0)) return@read
            botReads[botId] = target
            storeScope.launch {
                try {
                    applyRead(team, botId, target, markRead(team, botId, target))
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Still unread; opening the Bot again tries again.
                } finally {
                    if (botReads[botId] == target) botReads.remove(botId)
                }
            }
        }
    }

    /** A Bot's 1:1 chat, made the first time, and its own session read. Null when it couldn't be made or the workspace moved on. */
    suspend fun openBotChat(botId: String): String? {
        val read = botReader(botId)
        channels.firstOrNull { it.botId == botId }?.let { read(); return it.sessionId }
        val team = selectedTeam?.id ?: return null
        if (disposed || !hasAiAccess() || openingBotId != null || creatingBot) return null
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        fun current() = !disposed && hasAiAccess() && AiAccess.revision == consent &&
            selectedTeam?.id == team && workspaceRevision == workspace
        openingBotId = botId
        clearBotChatError()
        try {
            // `channels` is the first 100 chats and may be a stale read: only the whole listing says there is none.
            val listed = BotChatLookup.find(botId) { scope, cursor ->
                NuphosApi.conversations(token, team, cursor = cursor, limit = 100, scope = scope, channels = true)
            }
            if (!current()) return null
            listed?.let { read(); return it.sessionId }
            return makeBotChat(team, botId, ::current)?.also { read() }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            if (current()) { botChatError = "Couldn't open this Bot. Try again."; botChatFailedId = botId }
            return null
        } finally {
            if (workspaceRevision == workspace) openingBotId = null
        }
    }

    var creatingBot by mutableStateOf(false)
        private set
    var newBotError by mutableStateOf<String?>(null)
        private set
    /** A new Bot whose chat couldn't be made, so trying again doesn't make a second Bot. */
    var newBotWaitingForChat by mutableStateOf<String?>(null)
        private set
    /** The New Bot sheet was closed: anything it left waiting is now just a Bot on the list. */
    fun forgetNewBot() { newBotError = null; newBotWaitingForChat = null }

    /** "+" on Bots: the Bot with the picked name and face, then its 1:1 chat. Null if either didn't happen. */
    suspend fun createBot(title: String, avatar: String, runtime: ai.nuphos.android.data.RuntimeBinding? = null): String? {
        val team = selectedTeam?.id ?: return null
        if (disposed || !hasAiAccess() || creatingBot || openingBotId != null) return null
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        fun current() = !disposed && hasAiAccess() && AiAccess.revision == consent &&
            selectedTeam?.id == team && workspaceRevision == workspace
        creatingBot = true
        newBotError = null
        try {
            // A Bot with no runtime to run on would take posts and never answer, without saying why.
            if (newBotWaitingForChat == null && runtime == null) {
                val runtimes = ai.nuphos.android.data.AgentRuntimeApi(token, team).catalog()
                // The workspace or consent may have changed while the list loaded: nothing is created for the old one.
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                if (!current()) return null
                if (runtimes.isEmpty()) {
                    newBotError = strings.getString(R.string.shell_bot_no_runtime)
                    return null
                }
            }
            val bot = newBotWaitingForChat ?: BotActions.create(token, team, title, avatar,
                runtime?.runtimeId, runtime?.agentRuntime, runtime?.displayLabel)
            if (!current()) return null
            newBotWaitingForChat = bot
            BotFaces.learn(bot, avatar)
            reload()
            // Bots lists it from its own listing, so it shows even if its chat below fails.
            loadChannels()
            if (!current()) return null
            val chat = makeBotChat(team, bot, ::current) ?: return null
            newBotWaitingForChat = null
            return chat
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            if (current()) newBotError = if (newBotWaitingForChat != null) strings.getString(R.string.shell_bot_chat_failed)
                else strings.getString(R.string.shell_bot_create_failed)
            return null
        } finally {
            if (workspaceRevision == workspace) creatingBot = false
        }
    }

    /** The viewer's own Bots that may join a group chat; a teammate's public ones come from the team directory. */
    val addableBots: List<AgentConversation> get() = bots.filter { it.isOwner == true && it.readOnly != true && it.archivedAt == null }

    /**
     * New Group Chat (#5825): the chat, then its people and Bots, as Desktop's dialog adds them.
     * Throws only when no chat was made, so the sheet keeps its name and picks. Once it exists
     * the chat opens anyway, saying when anyone could not be added. Null if the workspace moved on.
     */
    suspend fun createGroupChat(title: String, people: List<String>, bots: List<String>): String? {
        val team = selectedTeam?.id ?: return null
        if (disposed || !hasAiAccess()) return null
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        fun current() = !disposed && hasAiAccess() && AiAccess.revision == consent &&
            selectedTeam?.id == team && workspaceRevision == workspace
        val chat = BotActions.createChannel(token, team, group = true, title = title)
        var missed = false
        if (people.isNotEmpty()) try {
            ai.nuphos.android.data.SessionSharingApi(token, team, chat).invite(people, grantComputerUse = false)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { missed = true }
        for (bot in bots) try {
            BotActions.addBot(token, team, chat, bot)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { missed = true }
        if (!current()) return null
        loadChannels()
        if (!current()) return null
        val session = channelSession(chat, title.takeIf { it.isNotEmpty() })
        if (missed) session?.notice = strings.getString(R.string.chats_new_group_partial)
        return chat
    }

    suspend fun loadChannels() {
        if (disposed || !hasAiAccess()) return
        val team = selectedTeam ?: return
        val generation = ++channelGeneration
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        fun current() = !disposed && hasAiAccess() && AiAccess.revision == consent && selectedTeam?.id == team.id &&
            workspaceRevision == workspace && generation == channelGeneration
        try {
            val (rows, botRows) = kotlinx.coroutines.coroutineScope {
                val chats = listOf(ConversationScope.Mine, ConversationScope.Shared).map { scope ->
                    async { NuphosApi.conversations(token, team.id, limit = 100, scope = scope, channels = true).rows }
                }
                // A failed Bots read keeps the Bots shown and still refreshes the chats.
                val botPage = async {
                    try {
                        NuphosApi.conversations(token, team.id, limit = 100, bots = true)
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                }
                chats.flatMap { it.await() } to botPage.await()
            }
            if (!current()) return
            val kept = keptChats(team, rows)
            if (!current()) return
            if (botRows != null) bots = botRows.rows.filter { (it.teamId ?: team.id) == team.id }
            // A full listing of this workspace's Bots: the share sheet stops suggesting any other Bot (#5751).
            if (botRows != null && !botRows.hasMore)
                BotShareShortcuts.reconcile(shortcutContext, bots.map { it.sessionId }.toSet())
            // A listing only ever shows chats; an agent row from an older server is left out.
            channels = holdBehind(team, kept, rows.filter { it.isChannel && (it.teamId ?: team.id) == team.id }
                .distinctBy { it.sessionId }.map(::withLocalRead)).sortedByDescending { it.lastActiveAt }
            BotFaces.learn(channels)
            channelsLoaded = true
            // Written before the favorites read suspends, so a workspace switch cannot reach it; the pins are the last read.
            rememberLists(team, channels = channels, bots = bots,
                pins = botPins.favorites?.entries?.mapNotNull { it.sessionId })
            if (current()) loadFavorites()
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            // Keep what was shown; the next refresh tries again.
            if (current()) recheckTeams(e)
        }
    }

    /** A read of a chat the device keeps, made because its row in the list got ahead of it. */
    private class CatchUp(val chat: ChannelSession) { var overdue = false }
    private val catchUps = mutableMapOf<String, CatchUp>()
    private val catchUpPermits = Semaphore(CATCH_UPS_AT_ONCE)
    /** The newest rows of the chats still being caught up. */
    private val heldRows = mutableMapOf<String, AgentConversation>()

    /**
     * A chat the device keeps, which is behind the messages its new row previews, is read first, and the
     * list shows the row as before until that read ends: tapped at once, the chat has what its preview
     * shows (#8665, as iOS). A row is compared with what the device holds, not with the last list, so a
     * read that failed or never ran is made by the next list read. One read at a time per chat; a read
     * that fails or takes [PREVIEW_HOLD_MS] holds nothing back.
     */
    private fun holdBehind(team: Team, kept: LaunchChats.Login?, rows: List<AgentConversation>): List<AgentConversation> {
        val shown = channels.associateBy { it.sessionId }
        heldRows.clear()
        return rows.map { row ->
            val id = row.sessionId
            val before = shown[id]
            val running = catchUps[id]
            val open = channelSessions[team.id to id]
            val holds = if (open != null) open.messageCount else kept?.messageCount(id)
            // On screen it reads itself, and a row without a count says nothing of what it previews.
            if (open?.onScreen == true || running?.overdue == true ||
                row.messageCount == 0 || holds == row.messageCount) return@map row
            val chat = open?.takeIf { it.messageCount != null }
                ?: running?.chat
                ?: if (open == null && kept != null && holds != null) keptChat(team, row, kept) else null
            if (chat == null) return@map row
            heldRows[id] = row
            if (running == null) catchUp(row, chat)
            before ?: row
        }
    }

    /**
     * The team's chats in the device's cache, null when it keeps none: catching up writes the kept copy, and
     * a team whose chats are not kept, as an encrypted one's, has none to write. The copies not counted yet
     * are decoded here, off the main thread.
     */
    private suspend fun keptChats(team: Team, rows: List<AgentConversation>): LaunchChats.Login? {
        val closed = rows.map { it.sessionId }.filter { (team.id to it) !in channelSessions }
        return withContext(Dispatchers.IO) {
            if (launchChats.keeps(token, team.id)) launchChats.Login(token, team.id).also { closed.forEach { id -> it.messageCount(id) } } else null
        }
    }

    /** A chat only the device's cache keeps, to read ahead of opening it. */
    private fun keptChat(team: Team, row: AgentConversation, kept: LaunchChats.Login) =
        ChannelSession(team.id, row.sessionId, row.displayTitle, ChannelSession.Api(token, team.id, row.sessionId), kept, openKept = false)

    private fun catchUp(row: AgentConversation, chat: ChannelSession) {
        val id = row.sessionId
        val running = CatchUp(chat)
        catchUps[id] = running
        // Not Main.immediate: a read that ends without suspending must not show its row before [channels] is set.
        storeScope.launch(Dispatchers.Main) {
            val limit = launch {
                delay(PREVIEW_HOLD_MS)
                if (catchUps[id] !== running) return@launch
                running.overdue = true
                heldRows.remove(id)?.let(::show)
            }
            val read = catchUpPermits.withPermit { chat.refresh(force = true) }
            limit.cancel()
            // The workspace may have changed during the read.
            if (catchUps[id] !== running) return@launch
            catchUps.remove(id)
            // A message that came in during the read waits for the next one.
            heldRows.remove(id)?.let { latest -> show(if (!read || latest.messageCount == chat.messageCount) latest else row) }
        }
    }

    /** Puts a row that was held back into the list. */
    private fun show(row: AgentConversation) {
        channels = channels.map { if (it.sessionId == row.sessionId) withLocalRead(row) else it }.sortedByDescending { it.lastActiveAt }
    }

    fun channel(sessionId: String): AgentConversation? = channels.firstOrNull { it.sessionId == sessionId }

    /** What this device has marked read, so a listing already on its way cannot bring a chat's dot back. */
    private val channelReads = mutableMapOf<String, Long>()

    private fun withLocalRead(row: AgentConversation): AgentConversation {
        val read = channelReads[row.sessionId] ?: return row
        val activity = HistoryStatus.sequence(row.activitySeq) ?: return row
        if ((HistoryStatus.sequence(row.readSeq) ?: 0) >= read) return row
        return row.copy(readSeq = ai.nuphos.android.data.JsonValue.Number(read.toDouble()), unread = ai.nuphos.android.data.JsonValue.Bool(activity > read))
    }

    /** Marks an open chat read; its row shows as read at once, not only after the next listing. */
    suspend fun markChannelRead(teamId: String, sessionId: String, seq: Long) {
        if (disposed || !hasAiAccess() || selectedTeam?.id != teamId) return
        val state = markRead(teamId, sessionId, seq)
        if (disposed || !hasAiAccess() || selectedTeam?.id != teamId) return
        channelReads[sessionId] = maxOf(channelReads[sessionId] ?: 0, minOf(seq, state.readSeq))
        channels = channels.map { if (it.sessionId == sessionId) withLocalRead(it) else it }
    }

    /** The runtime state the last checks found for agents in an open chat. An agent not checked yet has no entry. */
    private var agentTurns by mutableStateOf<Map<String, JsonValue>>(emptyMap())

    /** The runtime state last seen for an agent in an open chat: its own check, else its row in the list. */
    fun agentRuntime(sessionId: String): JsonValue? =
        agentTurns[sessionId] ?: conversations.firstOrNull { it.sessionId == sessionId }?.runtimeState

    /** The same for a chat's member: what its own check or row says, else the chat's member list, all there is of a teammate's Bot. */
    fun agentRuntime(agent: ChannelAgent): JsonValue? = agentRuntime(agent.sessionId) ?: agent.runtimeState

    /** When each checked agent's current run started; null when its check found no run or no start. */
    private var agentRunStarts by mutableStateOf<Map<String, Instant?>>(emptyMap())

    /** When the agent's current run started: its own check, else its row in the list. */
    fun runStartedAt(sessionId: String): Instant? =
        if (sessionId in agentRunStarts) agentRunStarts[sessionId]
        else RuntimeObservation.runStart(conversations.firstOrNull { it.sessionId == sessionId }?.activeRun?.get("startedAt")?.stringValue)

    /** The agent is in a turn that answers this chat; a turn about anything else shows no line there. */
    fun typingIn(sessionId: String, channelId: String): Boolean = RuntimeObservation.typingIn(agentRuntime(sessionId), channelId)

    /**
     * Asks each agent in an open chat whether it is in a turn. The agent list is one page of many
     * and is left as it is. An agent that can't be read keeps what was last known.
     */
    suspend fun loadAgentTurns(sessionIds: List<String>) {
        val team = selectedTeam ?: return
        val workspace = workspaceRevision
        for (id in sessionIds) {
            if (disposed || !hasAiAccess() || selectedTeam?.id != team.id || workspace != workspaceRevision) return
            try {
                val detail = NuphosApi.conversationDetail(token, team.id, id, tail = 1)
                if (disposed || !hasAiAccess() || selectedTeam?.id != team.id || workspace != workspaceRevision) return
                agentTurns = agentTurns + (id to (detail.runtimeState ?: JsonValue.obj()))
                agentRunStarts = agentRunStarts + (id to RuntimeObservation.runStart(detail.activeRun?.startedAt))
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                // Keep what was shown; the next check tries again.
            }
        }
    }

    private val channelSessions = mutableMapOf<Pair<String, String>, ChannelSession>()

    /** One chat session per workspace and chat, dropped with the workspace. */
    fun channelSession(sessionId: String, title: String? = null): ChannelSession? {
        val team = selectedTeam ?: return null
        if (disposed || !hasAiAccess()) return null
        val key = team.id to sessionId
        // The most recent chats, as for Tasks: re-inserted last, the front let go past the limit.
        channelSessions.remove(key)?.let { kept -> channelSessions[key] = kept; return kept }
        if (channelSessions.size >= RETAINED_CHATS) channelSessions.entries.firstOrNull { it.value.idle }?.let { channelSessions.remove(it.key) }
        return channelSessions.getOrPut(key) {
            ChannelSession(team.id, sessionId, title ?: channel(sessionId)?.displayTitle ?: strings.getString(R.string.shell_chat_fallback_title),
                ChannelSession.Api(token, team.id, sessionId), launchChats.Login(token, team.id))
                // The list row's icon shows at once; the chat's own load keeps it current.
                .also { session ->
                    val row = channel(sessionId)
                    session.faces = row?.faces.orEmpty()
                    session.groupPhoto = row?.groupPhoto
                    session.botId = row?.botId
                }
        }
    }

    private var inbox: Pair<String, OpenQuestions>? = null

    /** The workspace's open questions: the Inbox page and its badge, dropped with the workspace. */
    fun openQuestions(): OpenQuestions? {
        val team = selectedTeam ?: return null
        if (disposed || !hasAiAccess()) return null
        inbox?.takeIf { it.first == team.id }?.let { return it.second }
        return OpenQuestions(OpenQuestions.Api(token, team.id))
            .also { inbox = team.id to it }
    }

    /** Where the viewer is @mentioned in the workspace: listed and counted with [openQuestions]. */
    fun channelMentions(): ChannelMentions? {
        val team = selectedTeam ?: return null
        if (disposed || !hasAiAccess()) return null
        return ChannelMentions { ChannelMentionsApi.list(token, team.id) }
    }

    private fun resetHistory() {
        botPins.reset()
        cachedPins = null
        if (archivedTeam != selectedTeam?.id) clearArchived()
        runtimesGeneration++
        runtimesListedFor = null
        hasRuntimes = null
        creationRuntimes = null
        startingBox = null
        agentDevices = null
        agentDevicesFailed = false
        channelGeneration++
        channels = emptyList()
        bots = emptyList()
        channelsLoaded = false
        listsFromCache = false
        unfinishedBotChats.clear()
        openingBotId = null
        clearBotChatError()
        creatingBot = false
        forgetNewBot()
        channelSessions.clear()
        catchUps.clear()
        heldRows.clear()
        inbox = null
        channelReads.clear()
        agentTurns = emptyMap()
        agentRunStarts = emptyMap()
        refreshRequests.invalidate()
        isReloading = false
        loadGeneration++
        conversations = emptyList()
        nextCursor = null
        nextScope = ConversationScope.Mine
        hasMore = false
        isLoadingMore = false
        phase = Phase.Idle
        phaseError = null
        historyObservations.clear()
        historyRevision++
    }
    private fun mergeHistory(rows: List<AgentConversation>, teamId: String) = rows.map { incoming ->
        HistoryStatus.mergeList(incoming, conversations.firstOrNull {
            it.sessionId == incoming.sessionId && (it.teamId ?: teamId) == (incoming.teamId ?: teamId)
        }, teamId)
    }
    fun foldedThreadIds(accountId: String?, teamId: String?): Set<String> {
        if (accountId == null || teamId == null) return emptySet()
        return prefs.getStringSet("agent.folded.$accountId.$teamId", emptySet()).orEmpty().toSet()
    }
    fun saveFoldedThreadIds(accountId: String?, teamId: String?, ids: Set<String>) {
        if (accountId == null || teamId == null || selectedTeam?.id != teamId || !hasAiAccess()) return
        prefs.edit().putStringSet("agent.folded.$accountId.$teamId", ids.toSet()).apply()
    }
    suspend fun rename(session: ChatSession, title: String) {
        require(session.canManage) { "Only the owner can rename this agent." }
        ConversationActions.rename(token, session.teamId, session.sessionId, title)
        session.reloadFromServer()
        reload()
    }
    suspend fun archive(session: ChatSession, archived: Boolean) {
        require(session.canArchive) { "Only someone in this task can archive it." }
        ConversationActions.archive(token, session.teamId, session.sessionId, archived)
        session.reloadFromServer()
        reload()
        loadArchived()
    }

    var rowActionSessionId: String? by mutableStateOf(null)
        private set
    var rowActionError: String? by mutableStateOf(null)
        private set
    fun clearRowActionError() { rowActionError = null }
    /** The owner archives it for everyone; someone else in a Task, for themselves (#3686). */
    fun canArchive(row: AgentConversation) = currentActionRow(row)?.let {
        (it.canArchive ?: it.canManage ?: (it.isOwner == true)) && it.readOnly != true
    } == true

    fun canRename(row: AgentConversation) = currentActionRow(row)?.let {
        (it.canManage ?: (it.isOwner == true)) && it.readOnly != true
    } == true

    suspend fun rename(row: AgentConversation, title: String): Boolean {
        val current = currentActionRow(row) ?: return false
        val team = selectedTeam?.id ?: return false
        if (!canRename(current) || rowActionSessionId != null) return false
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        fun valid() = !disposed && hasAiAccess() && AiAccess.revision == consent &&
            selectedTeam?.id == team && workspaceRevision == workspace && canRename(row)
        rowActionSessionId = current.sessionId
        rowActionError = null
        try {
            val validTitle = requireNotNull(ConversationActions.validTitle(title)) { "Title must contain 1–120 characters." }
            val detail = NuphosApi.conversationDetail(token, team, current.sessionId, tail = 1, runtimeState = false)
            if (!valid()) return false
            require(detail.readOnly != true && (detail.canManage ?: (detail.isOwner == true))) { "Only the owner can rename this agent." }
            ConversationActions.rename(token, team, current.sessionId, validTitle)
            if (!valid()) return false
            val confirmed = NuphosApi.conversationDetail(token, team, current.sessionId, tail = 1, runtimeState = false)
            if (!valid()) return false
            require(confirmed.title == validTitle) { "The updated title could not be confirmed. Refresh and try again." }
            conversations = conversations.map { if (it.sessionId == current.sessionId && (it.teamId ?: team) == team) it.copy(title = confirmed.title) else it }
            bots = bots.map { if (it.sessionId == current.sessionId && (it.teamId ?: team) == team) it.copy(title = confirmed.title) else it }
            sessions[SessionKey(team, current.sessionId)]?.applyConfirmedTitle(validTitle)
            return true
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (valid()) rowActionError = e.message ?: strings.getString(R.string.shell_rename_failed)
            return false
        } finally {
            if (workspaceRevision == workspace) rowActionSessionId = null
        }
    }

    private fun currentActionRow(row: AgentConversation): AgentConversation? {
        val team = selectedTeam?.id ?: return null
        if (disposed || !hasAiAccess() || (row.teamId != null && row.teamId != team)) return null
        // A Bot whose history page isn't loaded yet acts from the Bots listing, as iOS's bot(of:) reads both.
        return conversations.firstOrNull { it.sessionId == row.sessionId && (it.teamId ?: team) == team }
            ?: bots.firstOrNull { it.sessionId == row.sessionId && it.isBot && (it.teamId ?: team) == team }
    }

    /** Read fresh server metadata without opening a chat or resuming its active turn. */
    private suspend fun rowAction(row: AgentConversation, archive: Boolean) {
        val current = currentActionRow(row) ?: return
        val team = selectedTeam?.id ?: return
        if (rowActionSessionId != null || !canArchive(current) || current.isArchived != row.isArchived) return
        val revision = workspaceRevision
        fun valid() = !disposed && hasAiAccess() && selectedTeam?.id == team && workspaceRevision == revision && currentActionRow(row) != null
        rowActionSessionId = current.sessionId
        rowActionError = null
        try {
            val detail = NuphosApi.conversationDetail(token, team, current.sessionId, tail = 1, runtimeState = false)
            if (!valid()) return
            require(detail.readOnly != true && (detail.canArchive ?: detail.canManage ?: (detail.isOwner == true)))
            // A retained confirmation must not invert a concurrently changed archive state.
            require((detail.archivedAt != null) == row.isArchived)
            ConversationActions.archive(token, team, current.sessionId, archive)
            if (valid()) {
                reload()
                loadArchived()
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            if (valid()) rowActionError = strings.getString(R.string.shell_action_failed)
        } finally {
            if (workspaceRevision == revision) rowActionSessionId = null
        }
    }
    suspend fun archive(row: AgentConversation, archived: Boolean) = rowAction(row, archived)

    // MARK: Make this a Bot, Turn into a Task, Archive Bot (iOS #1708; Archive Bot as on Desktop)
    /** Only the owner turns their own Task into a Bot or back, as on iOS. */
    fun canSetBot(row: AgentConversation) = currentActionRow(row)?.let {
        it.isOwner == true && it.readOnly != true && !it.isChannel && !it.isArchived
    } == true

    /** "Make this a Bot" gives back its 1:1 chat to open. "Turn into a Task" gives back null. */
    suspend fun setBot(row: AgentConversation, bot: Boolean): String? {
        val current = currentActionRow(row) ?: return null
        val team = selectedTeam?.id ?: return null
        if (!canSetBot(current) || current.isBot == bot || rowActionSessionId != null || archivingBotId != null) return null
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        fun valid() = !disposed && hasAiAccess() && AiAccess.revision == consent && selectedTeam?.id == team && workspaceRevision == workspace
        rowActionSessionId = current.sessionId
        rowActionError = null
        try {
            BotActions.setBot(token, team, current.sessionId, bot)
            if (!valid()) return null
            reload()
            if (!valid()) return null
            loadChannels()
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            if (valid()) rowActionError = if (bot) "Couldn't make this a Bot. Try again." else "Couldn't turn this into a Task. Try again."
            return null
        } finally {
            if (workspaceRevision == workspace) rowActionSessionId = null
        }
        if (!bot || !valid()) return null
        // The Bot exists now. Its chat is a step of its own, which Bots can try again.
        val chat = openBotChat(current.sessionId)
        if (chat == null && botChatError != null && valid()) {
            clearBotChatError()
            rowActionError = strings.getString(R.string.shell_bot_now_chat_failed)
        }
        return chat?.takeIf { valid() }
    }

    var archivingBotId by mutableStateOf<String?>(null)
        private set
    /** What the last Archive Bot left to say, shown only in the workspace it was in. */
    val botArchiveIssue: BotArchiveIssues.Issue?
        get() = BotArchiveIssues.of(token)?.takeIf { !disposed && it.teamId == selectedTeam?.id }
    fun dismissBotArchiveIssue() = BotArchiveIssues.clear(token)

    /** A Bot by id: from the history, or from the Bots listing when its page isn't loaded yet. */
    fun botRow(botId: String) = conversations.firstOrNull { it.sessionId == botId } ?: bots.firstOrNull { it.sessionId == botId }

    /** The faces this team can pick, or null when they can't be read, so the pickers then list every bundled face. */
    suspend fun pickableFaces(): Set<String>? {
        val team = selectedTeam?.id ?: return null
        return ai.nuphos.android.data.BotActions.pickableFaces(token, team)
    }

    /** Saves what changed in Edit Bot; sends only modified fields and updates local state. */
    suspend fun saveBot(
        botId: String,
        title: String?,
        face: Pair<String, String>?,
        instructions: String?,
    ) {
        if (title == null && face == null && instructions == null) return
        val team = selectedTeam?.id ?: return
        val workspace = workspaceRevision
        var savedTitle: String? = null
        var savedFace: Pair<String, String>? = null
        var savedInstructions: String? = null
        try {
            if (title != null) {
                savedTitle = ai.nuphos.android.data.ConversationActions.rename(token, team, botId, title)
            }
            if (face != null) {
                ai.nuphos.android.data.BotActions.setAvatar(token, team, botId, face.first, face.second)
                savedFace = face
            }
            if (instructions != null) {
                savedInstructions = ai.nuphos.android.data.BotActions.setInstructions(token, team, botId, instructions)
            }
        } finally {
            if ((savedTitle != null || savedFace != null || savedInstructions != null) &&
                !disposed && selectedTeam?.id == team && workspaceRevision == workspace
            ) {
                if (savedFace != null) {
                    ai.nuphos.android.model.BotFaces.learn(botId, savedFace.first, savedFace.second.takeUnless { it == "none" })
                }
                fun updated(rows: List<AgentConversation>) = rows.map {
                    if (it.sessionId == botId && (it.teamId ?: team) == team) {
                        it.copy(
                            title = savedTitle ?: it.title,
                            avatar = savedFace?.first ?: it.avatar,
                            avatarBackground = if (savedFace != null) savedFace.second.takeUnless { bg -> bg == "none" } else it.avatarBackground,
                            instructions = savedInstructions ?: it.instructions,
                        )
                    } else it
                }
                bots = updated(bots)
                conversations = updated(conversations)
            }
        }
        if (disposed || selectedTeam?.id != team || workspaceRevision != workspace) return
        reload()
        loadChannels()
    }

    /**
     * Gives a Bot a photo for a face. It takes effect at once, without Edit Bot's Save, as on Desktop.
     * Returns the URL the photo is served from.
     */
    suspend fun uploadBotPhoto(botId: String, image: ByteArray): String {
        val team = selectedTeam?.id ?: throw NuphosApi.Failure.InvalidResponse
        val workspace = workspaceRevision
        val avatar = ai.nuphos.android.data.BotActions.uploadPhoto(token, team, botId, image)
        if (!disposed && selectedTeam?.id == team && workspaceRevision == workspace) {
            ai.nuphos.android.model.BotFaces.learn(botId, avatar, null)
            fun updated(rows: List<AgentConversation>) = rows.map {
                if (it.sessionId == botId && (it.teamId ?: team) == team) it.copy(avatar = avatar, avatarBackground = null) else it
            }
            bots = updated(bots)
            conversations = updated(conversations)
            reload()
            loadChannels()
        }
        return avatar
    }

    /** The owner's own Bot, listed and not archived. Its chats go with it. */
    fun canArchiveBot(botId: String) = botRow(botId)?.let { bot ->
        selectedTeam != null && bot.isBot && !bot.isArchived && bot.isOwner == true && bot.readOnly != true
    } == true && !disposed && hasAiAccess()

    fun archiveBot(botId: String) = runBotArchive(botId) { it.run(botId) }

    /** After a partial result: puts back the chats it reports as archived, after reading where they are now. */
    fun restoreBotChats() {
        val issue = botArchiveIssue ?: return
        val ids = issue.chats.filterValues { it != BotArchive.State.NotArchived }.keys
        if (ids.isEmpty()) return
        runBotArchive(issue.botId, issue.botTitle, requireListed = false) { it.restoreChats(issue.botId, ids) }
    }

    private fun runBotArchive(botId: String, title: String? = null, requireListed: Boolean = true,
        action: suspend (BotArchive) -> BotArchive.Result) {
        val team = selectedTeam?.id ?: return
        if (disposed || !hasAiAccess() || archivingBotId != null || rowActionSessionId != null) return
        if (requireListed && !canArchiveBot(botId)) return
        val botTitle = title ?: botRow(botId)?.displayTitle ?: return
        val workspace = workspaceRevision
        val consent = AiAccess.revision
        val signedIn = token
        // Checked before every request: access, the session and the workspace as they were when it began.
        fun allowed() = !disposed && hasAiAccess() && AiAccess.revision == consent && selectedTeam?.id == team && workspaceRevision == workspace
        val archive = BotArchive(
            listChats = { cursor -> NuphosApi.conversations(signedIn, team, cursor = cursor, limit = 100,
                scope = ConversationScope.Mine, includeArchived = true, channels = true) },
            setArchived = { id, archived -> ai.nuphos.android.data.ConversationActions.archive(signedIn, team, id, archived) },
            allowed = ::allowed,
        )
        archivingBotId = botId
        val signInEpoch = BotArchiveIssues.epoch
        BotArchiveIssues.clear(signedIn)
        BotArchiveIssues.scope.launch {
            val result = try { action(archive) } finally { if (archivingBotId == botId) archivingBotId = null }
            val quiet = result == BotArchive.Result.Archived || (result is BotArchive.Result.NotChanged && result.reason == null)
            if (!quiet) BotArchiveIssues.put(signedIn, BotArchiveIssues.Issue(team, botId, botTitle, result), signInEpoch)
            if (allowed()) storeScope.launch { reload(); loadChannels(); loadArchived() }
        }
    }

    private var watchingSessionIds by mutableStateOf(emptySet<String>())
    /** Only the conversation being changed waits: every other one stays available. */
    fun isChangingWatch(sessionId: String) = sessionId in watchingSessionIds
    var watchError: String? by mutableStateOf(null)
        private set
    fun clearWatchError() { watchError = null }
    fun canWatch(row: AgentConversation) = !disposed && hasAiAccess() && selectedTeam != null &&
        (row.teamId == null || row.teamId == selectedTeam?.id) && row.watching != null

    suspend fun setWatching(row: AgentConversation) {
        val team = selectedTeam?.id ?: return
        val current = currentActionRow(row) ?: return
        if (!canWatch(current) || current.watching != row.watching) return
        changeWatching(team, current.sessionId, !requireNotNull(current.watching))
    }
    suspend fun setWatching(session: ChatSession) {
        if (!session.canWatch || selectedTeam?.id != session.teamId) return
        changeWatching(session.teamId, session.sessionId, !requireNotNull(session.watching))
    }
    suspend fun refreshWatchState() {
        val team = selectedTeam?.id ?: return
        val revision = workspaceRevision
        reload()
        for (session in sessions.values.filter { it.teamId == team }.toList()) {
            if (disposed || !hasAiAccess() || selectedTeam?.id != team || workspaceRevision != revision) return
            try { session.refreshWatching() } catch (e: kotlinx.coroutines.CancellationException) { throw e
            } catch (_: Exception) {
                if (!disposed && hasAiAccess() && selectedTeam?.id == team && workspaceRevision == revision)
                    watchError = strings.getString(R.string.shell_watch_refresh_failed)
            }
        }
    }
    private suspend fun changeWatching(team: String, id: String, watching: Boolean) {
        if (disposed || !hasAiAccess() || id in watchingSessionIds) return
        val revision = workspaceRevision
        fun current() = !disposed && hasAiAccess() && selectedTeam?.id == team && workspaceRevision == revision
        watchingSessionIds = watchingSessionIds + id
        watchError = null
        // Released once, when this write ends: by then a later write may hold the same conversation.
        var writing = true
        fun writeEnded() {
            if (writing && current()) watchingSessionIds = watchingSessionIds - id
            writing = false
        }
        try {
            ConversationActions.watch(token, team, id, watching)
            if (!current()) return
            // Reads that started before this write can no longer land, but what's shown stays:
            // the row changed here is known, and DELETE's cascade comes from the reads below.
            loadGeneration++
            isLoadingMore = false
            conversations = conversations.map { if (it.sessionId == id && (it.teamId ?: team) == team) it.copy(watching = watching) else it }
            bots = bots.map { if (it.sessionId == id && (it.teamId ?: team) == team) it.copy(watching = watching) else it }
            val affected = sessions.values.filter { it.teamId == team }.toList()
            affected.forEach { if (it.sessionId == id) it.applyWatching(watching) else it.watchingChangedElsewhere() }
            // The item can be used again while the reads below run.
            writeEnded()
            reload()
            var refreshFailed = phaseError != null
            for (session in affected) {
                if (!current()) return
                try { session.refreshWatching() } catch (e: kotlinx.coroutines.CancellationException) { throw e
                } catch (_: Exception) { if (session.loaded) refreshFailed = true }
            }
            if (current() && refreshFailed) watchError = strings.getString(R.string.shell_watch_saved_refresh_failed)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e
        } catch (e: Exception) {
            if (current()) watchError = strings.getString(R.string.shell_watch_update_failed)
        } finally {
            writeEnded()
        }
    }

    var unlinkingSessionId: String? by mutableStateOf(null)
        private set
    var unlinkError: String? by mutableStateOf(null)
        private set

    fun canUnlink(row: AgentConversation): Boolean =
        !disposed && hasAiAccess() && selectedTeam != null &&
            (row.teamId == null || row.teamId == selectedTeam?.id) &&
            row.isOwner == true && row.readOnly != true && !row.parentSessionId.isNullOrBlank()

    fun clearUnlinkError() { unlinkError = null }

    suspend fun unlinkParent(row: AgentConversation) {
        val teamId = selectedTeam?.id ?: return
        // Re-resolve the loaded row, rather than trusting a retained menu/confirmation.
        val current = currentActionRow(row) ?: return
        if (!canUnlink(current) || current.parentSessionId != row.parentSessionId || unlinkingSessionId != null) return
        val revision = workspaceRevision
        fun isCurrent() = !disposed && hasAiAccess() && workspaceRevision == revision && selectedTeam?.id == teamId
        unlinkingSessionId = current.sessionId
        unlinkError = null
        try {
            ConversationActions.unlinkParent(token, teamId, current.sessionId)
            if (!isCurrent()) return
            // Discard earlier reads so an old page cannot reattach the child. Keep all
            // loaded pages, pins, descendants and drafts; every tree section derives here.
            loadGeneration++
            isReloading = false
            isLoadingMore = false
            conversations = conversations.map {
                if (it.sessionId == current.sessionId && (it.teamId ?: teamId) == teamId) it.copy(parentSessionId = null) else it
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent()) unlinkError = when {
                e is NuphosApi.Failure.Unauthorized -> strings.getString(R.string.shell_session_expired)
                e is ai.nuphos.android.data.AgentChatApi.Conflict.Other && e.status in setOf(403, 404) ->
                    strings.getString(R.string.shell_unlink_forbidden)
                else -> strings.getString(R.string.shell_unlink_failed)
            }
        } finally {
            if (isCurrent()) unlinkingSessionId = null
        }
    }

    private var credentials by mutableStateOf(CredentialDraft())
    /** Device-test fixtures only: [catalog] as if it had loaded, without the network. */
    internal fun seedCredentialCatalog(catalog: CredentialCatalog) { credentials = CredentialDraft(catalog = catalog) }
    val credentialCatalog: CredentialCatalog? get() = credentials.catalog
    val credentialCatalogError: String? get() = credentials.error
    val credentialsReady: Boolean get() = !disposed && hasAiAccess() && credentials.isReady
    val credentialSelection: CredentialSelection get() = credentials.selection
    var permissionMode by mutableStateOf(PermissionMode.from(permissionPick.read()))
        private set
    var pendingPrompt: ai.nuphos.android.model.ComposerSubmission? = null

    private val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** For work that has to finish even when the page that started it is gone. */
    val workScope: CoroutineScope get() = storeScope
    var loadGeneration by mutableStateOf(0)
        private set
    private data class SessionKey(val teamId: String, val sessionId: String)
    // Insertion-ordered: the last one asked for is last, so the front is the least recently used.
    private val sessions = mutableMapOf<SessionKey, ChatSession>()

    /**
     * The chats kept in memory, as on Desktop (#3526): the most recent [RETAINED_CHATS]. One that is
     * replying or sending, or holds an unsent message, is never let go, and a screen still holding one it
     * lets go keeps using it.
     */
    private fun retained(key: SessionKey, make: () -> ChatSession): ChatSession {
        val session = sessions.remove(key) ?: make()
        sessions[key] = session
        val over = sessions.size - RETAINED_CHATS
        if (over > 0) sessions.entries.filter { it.key != key && it.value.idle && !it.value.holdsUnsent }.take(over).forEach { sessions.remove(it.key) }
        return session
    }
    private val hasAiAccess = AiAccess.bind(token)

    private var newModelKey: Triple<Long, String, String>? = null
    var newModelSettings by mutableStateOf<ModelSettingsStore?>(null)
        private set

    init {
        // Work outlives the view. Clean it only when its account capability expires.
        storeScope.launch {
            snapshotFlow { hasAiAccess() }.first { !it }
            disposeForConsent()
        }
    }

    fun updatePermissionMode(mode: PermissionMode) {
        permissionMode = mode
        permissionPick.write(mode)
    }

    fun updateCredentialSelection(selection: CredentialSelection) {
        if (disposed || !hasAiAccess() || selectedTeam == null) return
        credentials = credentials.copy(selection = selection.copy(newConversation = true))
    }

    suspend fun loadCredentialOptions(force: Boolean = false) {
        if (disposed || !hasAiAccess()) return
        val team = selectedTeam ?: return
        if (!force && credentialCatalog != null) return
        credentials = credentials.begin()
        val request = credentials.request
        val revision = workspaceRevision
        fun isCurrent() = !disposed && hasAiAccess() && selectedTeam?.id == team.id && workspaceRevision == revision
        try {
            val catalog = NuphosApi.credentialOptions(token, team.id)
            if (isCurrent()) credentials = credentials.finish(request, Result.success(catalog))
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent()) credentials = credentials.finish(request, Result.failure(e))
        }
    }

    /** [quiet] keeps the phase as it is while reading, so a poll's retry does not swap Home for the splash. */
    suspend fun loadTeams(quiet: Boolean = false, onExpired: () -> Unit = {}) {
        if (disposed || !hasAiAccess()) return
        val request = ++membershipRequest
        if (!quiet) teamsPhase = Phase.Loading
        try {
            val loaded = ai.nuphos.android.data.WorkspaceApi(token).memberships()
            if (disposed || !hasAiAccess() || request != membershipRequest) return
            teams = loaded
            teamsPhase = Phase.Loaded
            settleChats()
            val remembered = prefs.getString(LAST_TEAM_KEY, null)
            val pick = loaded.firstOrNull { it.id == remembered } ?: loaded.firstOrNull()
            if (listsFromCache && pick != null && pick.id == selectedTeam?.id) {
                // The team the device's lists showed is still a membership: refresh them in place.
                selectedTeam = pick
                reload()
            } else if (pick != selectedTeam) {
                workspaceRevision++
                rowActionSessionId = null
                rowActionError = null
                watchingSessionIds = emptySet()
                watchError = null
                unlinkingSessionId = null
                unlinkError = null
                selectedTeam = pick
                resetHistory()
                credentials = credentials.reset()
                reload()
            } else if (phase == Phase.Idle) {
                reload()
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (disposed || !hasAiAccess() || request != membershipRequest) return
            if (e is NuphosApi.Failure.Unauthorized) onExpired()
            teamsPhase = Phase.Failed
            phaseError = e.message
            // Lists opened from the device stay; Try again reads the memberships with them.
            if (teams.isEmpty() && selectedTeam == null) {
                phase = Phase.Failed
            }
        }
    }

    private var teamsRecheckedAt: Long? = null

    /** A refused list read may mean this team was left or deleted: read the memberships again, at most every 30 s, as iOS does. */
    private fun recheckTeams(e: Exception) {
        if (e !is NuphosApi.Failure.Unauthorized) return
        val now = System.nanoTime()
        if (teamsRecheckedAt?.let { now - it < 30_000_000_000L } == true) return
        teamsRecheckedAt = now
        storeScope.launch { loadTeams() }
    }

    fun acceptMemberships(saved: List<Team>, selectId: String? = null): Boolean {
        if (disposed || !hasAiAccess()) return false
        val verified = selectId?.let { id -> saved.firstOrNull { it.id == id } ?: return false }
        membershipRequest++
        teams = saved
        teamsPhase = Phase.Loaded
        settleChats()
        selectedTeam?.let { old ->
            val refreshed = saved.firstOrNull { it.id == old.id }
            if (refreshed == null) {
                workspaceRevision++
                rowActionSessionId = null
                rowActionError = null
                watchingSessionIds = emptySet()
                watchError = null
                unlinkingSessionId = null
                unlinkError = null
                selectedTeam = null
                resetHistory()
                savedLists = null
                launchLists.forget(token)
                credentials = credentials.reset()
            } else {
                if (refreshed != old) {
                    credentials = credentials.reset()
                    workspaceRevision++
                    rowActionSessionId = null
                    rowActionError = null
                    watchingSessionIds = emptySet()
                    watchError = null
                    unlinkingSessionId = null
                    unlinkError = null
                }
                selectedTeam = refreshed
            }
        }
        if (verified != null) select(verified)
        return true
    }

    fun select(team: Team) {
        if (disposed || !hasAiAccess()) return
        val verified = teams.firstOrNull { it.id == team.id } ?: return
        if (verified == selectedTeam) return
        workspaceRevision++
        rowActionSessionId = null
        rowActionError = null
        watchingSessionIds = emptySet()
        watchError = null
        unlinkingSessionId = null
        unlinkError = null
        membershipRequest++
        selectedTeam = verified
        resetHistory()
        prefs.edit().putString(LAST_TEAM_KEY, team.id).apply()
        credentials = credentials.reset()
        storeScope.launch { reload() }
    }

    /** Fresh, read-only catalog for composer suggestions; never prune or persist IAM here. */
    suspend fun mentionableComputers(teamId: String): List<CredentialCatalog.Item> {
        if (!hasAiAccess() || disposed || selectedTeam?.id != teamId) return emptyList()
        val revision = workspaceRevision
        val catalog = NuphosApi.credentialOptions(token, teamId)
        if (!hasAiAccess() || disposed || selectedTeam?.id != teamId || workspaceRevision != revision) return emptyList()
        return catalog.allItems.filter { it.provider.optionsKey == "devices" }
    }

    /** The viewer's own Bots and Tasks in `teamId`, every page, for the composer's `@` to filter. */
    suspend fun mentionableSessions(teamId: String): List<AgentConversation> {
        val rows = mutableListOf<AgentConversation>()
        val seen = mutableSetOf<String>()
        var cursor: String? = null
        do {
            if (!hasAiAccess() || selectedTeam?.id != teamId) return emptyList()
            val page = NuphosApi.conversations(token = token, teamId = teamId, cursor = cursor, limit = 100,
                scope = ConversationScope.Mine)
            rows += page.conversations
            cursor = page.nextCursor?.takeIf { page.hasMore && seen.add(it) }
        } while (cursor != null)
        if (!hasAiAccess() || selectedTeam?.id != teamId) return emptyList()
        return rows
    }

    suspend fun reload() {
        if (disposed || !hasAiAccess()) return
        val team = selectedTeam
        if (team == null) {
            // Without a team there is no list to read: retry the memberships that failed, as iOS does.
            // Quiet, so the poll is not cancelled by a splash and restarted at once (#7319).
            if (teamsPhase == Phase.Failed) {
                storeScope.launch { loadTeams(quiet = true) }
                return
            }
            resetHistory()
            if (teamsPhase == Phase.Loaded) phase = Phase.Loaded
            return
        }
        listRuntimes(force = false)
        // Once for each team: a list poll does not read the archived rows again.
        if (archivedTeam != team.id) storeScope.launch { loadArchived() }
        loadGeneration += 1
        isLoadingMore = false
        val generation = loadGeneration
        val workspace = workspaceRevision
        isReloading = true
        val hasLoadedHistory = phase == Phase.Loaded || conversations.isNotEmpty()
        if (!hasLoadedHistory) phase = Phase.Loading
        try {
            val observedAt = RuntimeObservation.now()
            // Every page of the agents the user owns or was invited to, as iOS reads them: Bots and their
            // threads are left out of this list, so one page can show a handful of Tasks above a "Load
            // more" that adds nothing to see.
            val rows = mutableListOf<AgentConversation>()
            var failedScope: ConversationScope? = null
            var failedCursor: String? = null
            for (scope in taskScopes) {
                val cursors = mutableSetOf<String>()
                var cursor: String? = null
                do {
                    val page = try {
                        NuphosApi.conversations(
                            token = token,
                            teamId = team.id,
                            cursor = cursor,
                            limit = pageSize,
                            scope = scope,
                        )
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        // A page that fails keeps what was read; "Load more" asks for it again. Without
                        // the very first page the list shown stays as it was.
                        if (cursor == null && scope == taskScopes.first()) throw e
                        failedScope = scope
                        failedCursor = cursor
                        break
                    }
                    if (generation != loadGeneration || selectedTeam?.id != team.id || workspace != workspaceRevision || disposed || !hasAiAccess()) return
                    rows += page.rows
                    cursor = page.nextCursor?.takeIf { page.hasMore && cursors.add(it) }
                } while (cursor != null)
                if (failedScope != null) break
            }
            if (generation != loadGeneration || selectedTeam?.id != team.id || workspace != workspaceRevision || disposed || !hasAiAccess()) return
            observeHistory(rows, team.id, observedAt)
            // A read that stopped part way keeps the rows already shown that it did not reach.
            val unread = if (failedScope != null) conversations else emptyList()
            conversations = (mergeHistory(rows, team.id) + unread).distinctBy { it.sessionId }.sortedByDescending { it.lastActiveAt }
            // The listing is the newer read of these agents' turns than a chat closed since.
            agentTurns = agentTurns - rows.map { it.sessionId }.toSet()
            agentRunStarts = agentRunStarts - rows.map { it.sessionId }.toSet()
            BotFaces.learn(conversations)
            // A later page that failed is asked for again.
            nextScope = failedScope ?: ConversationScope.Mine
            nextCursor = failedCursor
            hasMore = failedScope != null
            phase = Phase.Loaded
            phaseError = null
            listsFromCache = false
            rememberLists(team, conversations = conversations)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (generation != loadGeneration || selectedTeam?.id != team.id || workspace != workspaceRevision || disposed || !hasAiAccess()) return
            phase = if (hasLoadedHistory) Phase.Loaded else Phase.Failed
            phaseError = e.message
            recheckTeams(e)
        } finally {
            if (generation == loadGeneration) {
                isReloading = false
                if (phase == Phase.Loading) {
                    phase = if (hasLoadedHistory) Phase.Loaded else Phase.Failed
                    if (!hasLoadedHistory) phaseError = strings.getString(R.string.shell_task_list_interrupted)
                }
            }
        }
    }

    private val taskScopes = listOf(ConversationScope.Mine, ConversationScope.Shared)

    /** Runs on [workScope]: a list effect that restarts cancels its call, and that must not drop the page. */
    suspend fun loadMore() = workScope.launch { loadMore(allowDuringRefresh = false) }.join()

    private suspend fun loadMore(allowDuringRefresh: Boolean) {
        val team = selectedTeam
        var cursor = nextCursor
        var scope = nextScope
        if (disposed || !hasAiAccess() || (!allowDuringRefresh && isRefreshing) || isReloading || phase != Phase.Loaded || !hasMore || isLoadingMore || team == null) return
        isLoadingMore = true
        val generation = loadGeneration
        val workspace = workspaceRevision
        try {
            while (true) {
                val observedAt = RuntimeObservation.now()
                val page = NuphosApi.conversations(
                    token = token,
                    teamId = team.id,
                    cursor = cursor,
                    limit = pageSize,
                    scope = scope,
                )
                if (generation != loadGeneration || selectedTeam?.id != team.id || workspace != workspaceRevision || disposed || !hasAiAccess()) return
                observeHistory(page.rows, team.id, observedAt)
                val merged = mergeHistory(page.rows, team.id).distinctBy { it.sessionId }
                val seen = conversations.map { it.sessionId }.toSet()
                conversations = conversations.map { current ->
                    merged.firstOrNull { it.sessionId == current.sessionId && (it.teamId ?: team.id) == (current.teamId ?: team.id) } ?: current
                } + merged.filter { it.sessionId !in seen }
                conversations = conversations.sortedByDescending { it.lastActiveAt }
                BotFaces.learn(merged)
                val next = page.nextCursor?.takeIf { page.hasMore && it != cursor }
                // The scope still unread follows the one that just ended.
                val following = if (next == null) taskScopes.getOrNull(taskScopes.indexOf(scope) + 1) else null
                nextScope = following ?: scope
                nextCursor = next
                hasMore = next != null || following != null
                if (next != null || following == null) break
                // Read the following scope in the same go, so one tap brings everything that is left.
                scope = following
                cursor = null
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            // Leave what we have.
        } finally {
            if (generation == loadGeneration) isLoadingMore = false
        }
    }

    fun session(forConversation: AgentConversation): ChatSession {
        return retained(SessionKey(forConversation.teamId ?: selectedTeam?.id.orEmpty(), forConversation.sessionId)) {
            ChatSession(
                token = token,
                teamId = forConversation.teamId ?: selectedTeam?.id.orEmpty(),
                sessionId = forConversation.sessionId,
                title = forConversation.displayTitle,
                kept = launchChats,
            )
        }
    }

    fun session(sessionId: String, title: String): ChatSession {
        return retained(SessionKey(selectedTeam?.id.orEmpty(), sessionId)) {
            ChatSession(
                token = token,
                teamId = selectedTeam?.id.orEmpty(),
                sessionId = sessionId,
                title = title,
                kept = launchChats,
            )
        }
    }

    fun bindNewModelSettings(selection: RuntimeSelections.Selection?): ModelSettingsStore? {
        val runtime = selection?.selected
        val team = selectedTeam
        val key = if (runtime != null && team != null && selection.valid) Triple(workspaceRevision, runtime.id, runtime.provider) else null
        if (key != newModelKey) {
            newModelSettings?.invalidate()
            newModelKey = key
            newModelSettings = if (key == null || runtime == null || team == null) null else ModelSettingsStore(
                isCurrent = { !disposed && hasAiAccess() && selectedTeam?.id == team.id && workspaceRevision == key.first &&
                    selection.valid && selection.selected?.id == runtime.id && selection.selected?.provider == runtime.provider },
                writable = { true }, streaming = { false },
                read = { pick -> ai.nuphos.android.data.ModelSettingsApi.newConfig(token, team.id, runtime.id, pick) },
            )
        }
        return newModelSettings
    }

    fun newSession(selection: RuntimeSelections.Selection? = null): ChatSession? {
        if (!credentialsReady) return null
        val team = selectedTeam ?: return null
        if (selection != null && (!selection.valid || selection.teamId != team.id || selection.reselectionRequired)) return null
        val model = bindNewModelSettings(selection)
        if (model != null && !model.canStart) return null
        val session = ChatSession.fresh(token, team.id, selection?.binding, launchChats)
        session.presetPermissionMode(permissionMode)
        session.presetModelSettings(model?.initialPick.orEmpty())
        session.credentialAccess = credentialSelection
        return retained(SessionKey(team.id, session.sessionId)) { session }
    }

    fun disposeForConsent() {
        disposed = true
        newModelSettings?.invalidate()
        newModelSettings = null
        newModelKey = null
        credentials = credentials.reset()
        membershipRequest++
        workspaceRevision++
        rowActionSessionId = null
        rowActionError = null
        watchingSessionIds = emptySet()
        watchError = null
        unlinkingSessionId = null
        unlinkError = null
        resetHistory()
        clearArchived()
        storeScope.coroutineContext[Job]?.cancel()
        sessions.values.forEach { it.disposeForConsent() }
        sessions.clear()
        pendingPrompt?.attachments?.forEach { it.releaseOwnedCopy() }
        pendingPrompt = null
    }

    // MARK: Launch lists (#5221): the lists this account last read, shown before the first read answers.

    /** Whether the shown lists came from the device and have not been read from the server since. */
    private var listsFromCache = false
    /** The record last read from or written to the device, so a poll that changed nothing writes nothing. */
    private var savedLists: LaunchLists.Lists? = null

    /** What the device keeps follows the memberships just read, and what a chat has said of its team since. */
    private fun settleChats() {
        if (teamsPhase != Phase.Loaded) return
        teams.forEach { if (it.isEncrypted) TeamKeys.markEncrypted(it.id) }
        if (!launchChats.settle(token, teams.map { it.id }.filterNot(TeamKeys::encrypts).toSet())) return
        savedLists = null
        launchLists.forget(token)
    }

    private fun rememberLists(team: Team, conversations: List<AgentConversation>? = null,
        channels: List<AgentConversation>? = null, bots: List<AgentConversation>? = null, pins: List<String>? = null) {
        if (disposed || !hasAiAccess()) return
        settleChats()
        val kept = savedLists?.takeIf { it.team.id == team.id }
        val next = LaunchLists.Lists(team, conversations ?: kept?.conversations, channels ?: kept?.channels,
            bots ?: kept?.bots, pins ?: kept?.pins).bounded().let {
            // The rows carry opened titles and last messages, which stay in memory.
            if (launchChats.keeps(token, team.id)) it else LaunchLists.Lists(team, pins = it.pins)
        }
        if (next == kept?.copy(savedAt = 0)) return
        savedLists = next
        launchLists.remember(token, next)
    }

    init {
        // Paint what this account last read; the first listing then refreshes it in place.
        launchLists.read(token)?.takeIf { hasAiAccess() }?.let { cached ->
            savedLists = cached.copy(savedAt = 0)
            selectedTeam = cached.team
            listsFromCache = true
            cached.conversations?.let { rows ->
                conversations = rows
                BotFaces.learn(rows)
                phase = Phase.Loaded
            }
            if (cached.channels != null && cached.bots != null) {
                channels = cached.channels
                bots = cached.bots
                cachedPins = cached.pins
                BotFaces.learn(cached.channels)
                channelsLoaded = true
            }
        }
    }

    companion object {
        /** The chats kept in memory, Tasks and Bot chats each (#3526). */
        private const val RETAINED_CHATS = 20
        private const val CATCH_UPS_AT_ONCE = 4
        /** The longest a chat's new preview waits for the chat to be read. */
        private const val PREVIEW_HOLD_MS = 10_000L
        private const val LAST_TEAM_KEY = "nuphos.workspace.lastTeamId"
    }
}
