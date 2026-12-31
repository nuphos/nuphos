import Foundation
import Observation

/// Teams and the conversation list for the Agent page. One per signed-in
/// session; owns the listing, search and the selected team.
@Observable
final class AgentStore {
    /// What failed, and how to try it again.
    struct RowActionFailure {
        let title: String
        let message: String
        let retry: @MainActor () async -> Void
    }

    enum Phase: Equatable {
        case idle, loading, loaded, failed(String)
    }

    private var lastTeamKey: String { "nuphos.workspace.lastTeamId.\(LaunchCache.accountKey(token))" }

    private(set) var teams: [Team] = []
    private(set) var teamsPhase: Phase = .idle
    /// The share extension posts to this team's Bots (#5732).
    private(set) var selectedTeam: Team? { didSet { publishSharingContext() } }

    private(set) var conversations: [AgentConversation] = [] {
        didSet {
            BotFaces.shared.learn(conversations)
            reindexConversations()
        }
    }
    /// The loaded history, a Bot's own listing and a Bot's direct threads, by id. A row asks for
    /// its Bot or title while the list scrolls, so each is a lookup, not a scan of every row.
    private(set) var historyById: [String: AgentConversation] = [:]
    private(set) var botsById: [String: AgentConversation] = [:]
    private(set) var threadsByParent: [String: [AgentConversation]] = [:]

    private func reindexBots() {
        botsById = Dictionary(bots.map { ($0.sessionId, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private func reindexConversations() {
        historyById = Dictionary(conversations.map { ($0.sessionId, $0) }, uniquingKeysWith: { first, _ in first })
        var threads: [String: [AgentConversation]] = [:]
        for row in conversations where !row.isBot {
            if let parent = row.parentSessionId { threads[parent, default: []].append(row) }
        }
        threadsByParent = threads
    }
    private(set) var phase: Phase = .idle
    /// A list action or refresh that failed. The rows it acted on stay on screen.
    var rowActionFailure: RowActionFailure?
    /// Moves on with every change of workspace, so an answer to something done in
    /// the last one, even after coming back, is dropped rather than shown here.
    private var workspaceScope = 0
    /// Conversations with a Watch or Unwatch on its way.
    private(set) var watchChanges: Set<String> = []

    // MARK: - Chats (channels)

    /// The chats the viewer owns or joined, newest activity first.
    private(set) var channels: [AgentConversation] = [] {
        didSet {
            BotFaces.shared.learn(channels)
            refreshBotsList()
        }
    }
    /// The viewer's own Bots, listed by the server rather than found in the loaded history.
    private(set) var bots: [AgentConversation] = [] {
        didSet {
            BotFaces.shared.learn(bots)
            reindexBots()
            refreshBotsList()
        }
    }
    /// Set once the chats have loaded, so the home list can open on the right tab.
    private(set) var channelsLoaded = false

    /// Both listings the desktop sidebar reads: chats of one's own, then the ones joined.
    /// Then one's Bots, for those that have no chat yet.
    func loadChannels() async {
        guard let team = selectedTeam else { return }
        let query = search
        var rows: [AgentConversation] = []
        for scope in ["mine", "shared"] {
            guard let page = try? await NuphosAPI.conversations(
                token: token, teamId: team.id, limit: 100, search: query, scope: scope, channels: true
            ) else { return }
            let seen = Set(rows.map(\.sessionId))
            rows += page.conversations.filter { !seen.contains($0.sessionId) }
        }
        guard let botPage = try? await NuphosAPI.conversations(
            token: token, teamId: team.id, limit: 100, search: query, bots: true
        ) else { return }
        guard team.id == selectedTeam?.id, query == search, !Task.isCancelled else { return }
        // A chat the device keeps, which is behind the posts its new row previews, is read first,
        // and the list shows the row as before until that read lands: tapped at once, the chat
        // has what its preview shows (#5791). It is compared with what it holds, not with the
        // last list, so a read that failed or never ran is made by the next list read. A read
        // still running is left to finish.
        var shown = rows
        heldRows = [:]
        for (index, row) in rows.enumerated() where row.sessionId != polledChannel {
            let id = row.sessionId
            guard let kept = openedChannels[id] ?? (LaunchCache.hasChat(id, token: token) ? channel(for: row) : nil),
                  kept.revision?.messageCount.map({ $0 != row.messageCount }) == true else { continue }
            heldRows[id] = row
            if let before = channels.first(where: { $0.sessionId == id }) { shown[index] = before }
            guard catchUps[id] == nil else { continue }
            catchUps[id] = Task {
                var read = false
                await kept.refresh(force: true) {
                    read = true
                    // A post that came in during the read waits for the next one.
                    guard let latest = heldRows[id] else { return }
                    show(latest.messageCount == kept.revision?.messageCount ? latest : row)
                }
                catchUps[id] = nil
                // A read that failed holds nothing back.
                if !read, let latest = heldRows[id] { show(latest) }
            }
        }
        // A poll that read what is already shown writes nothing, so the lists do not redraw (#6513).
        let sortedChannels = shown.sorted { $0.lastActiveAt > $1.lastActiveAt }
        if channels != sortedChannels { channels = sortedChannels }
        if bots != botPage.conversations { bots = botPage.conversations }
        // A full listing of this workspace's Bots: the share sheet stops suggesting any other Bot (#5840).
        if query.isEmpty && !botPage.hasMore { BotShareSuggestions.reconcile(keeping: Set(bots.map(\.sessionId))) }
        if !channelsLoaded { channelsLoaded = true }
    }

    /// Puts a row the last read of the list held back into it.
    private func show(_ row: AgentConversation) {
        guard let index = channels.firstIndex(where: { $0.sessionId == row.sessionId }) else { return }
        var rows = channels
        rows[index] = row
        channels = rows.sorted { $0.lastActiveAt > $1.lastActiveAt }
    }

    /// Every chat, all pages of both listings.
    private func allChats(teamId: String) async throws -> [AgentConversation] {
        var rows: [AgentConversation] = []
        for scope in ["mine", "shared"] {
            var cursor: String?
            var cursors: Set<String> = []
            while true {
                let page = try await NuphosAPI.conversations(
                    token: token, teamId: teamId, cursor: cursor, limit: 100, scope: scope, channels: true
                )
                let seen = Set(rows.map(\.sessionId))
                rows += page.conversations.filter { !seen.contains($0.sessionId) }
                guard page.hasMore, let next = page.nextCursor, cursors.insert(next).inserted else { break }
                cursor = next
            }
        }
        return rows
    }

    /// Kept chats being read because the list showed them changed, one read at a time per chat.
    /// Opening one leaves its read running: a read that lands after a newer one is dropped.
    private var catchUps: [String: Task<Void, Never>] = [:]
    /// The rows the last read of the list held back, for chats behind them.
    @ObservationIgnored private var heldRows: [String: AgentConversation] = [:]
    /// The chat `poll` reads, which needs no read from the list.
    private var polledChannel: String?

    func channel(for conversation: AgentConversation) -> ChannelSession {
        channel(sessionId: conversation.sessionId, title: title(of: conversation), teamId: conversation.teamId)
    }

    /// The open chat's poll. Owned here, not by a view: SwiftUI can cancel a
    /// view's tasks while it stays on screen (#1440) and keeps a closed chat's
    /// view, with its session, after going back.
    private var channelPoll: Task<Void, Never>?

    /// The open agent conversation's idle poll, owned here for the same reason.
    private var conversationPoll: (session: ChatSession, task: Task<Void, Never>)?

    /// The chats opened last, newest first. Reopening one shows the
    /// transcript it already has while it reads the conversation again (#3525).
    @ObservationIgnored private var recentSessions: [ChatSession] = []

    /// The polls hold only their conversation, so they would outlive a signed-out store.
    deinit {
        channelPoll?.cancel()
        conversationPoll?.task.cancel()
    }

    /// Polls `channel` alone, or nothing when no chat is open.
    func poll(_ channel: ChannelSession?) {
        channelPoll?.cancel()
        polledChannel = channel?.channelId
        channelPoll = channel.map { channel in Task { await channel.poll() } }
    }

    /// Follows `session` alone, or nothing when no conversation is open. The one
    /// it replaces stops polling and lets go of any run it was following.
    func follow(_ session: ChatSession?) {
        guard session !== conversationPoll?.session else { return }
        if let open = conversationPoll {
            open.task.cancel()
            open.session.leave()
        }
        conversationPoll = session.map { session in (session, Task { await session.pollWhileIdle() }) }
    }

    /// Stops following `session` if it is still the one followed.
    func unfollow(_ session: ChatSession) {
        if conversationPoll?.session === session { follow(nil) }
    }

    /// Chats opened since sign-in: one opened again shows what it last read at once,
    /// while its poll reads it again (#3525). One that failed to load starts over, as an agent session does.
    private var openedChannels: [String: ChannelSession] = [:]

    func channel(sessionId: String, title: String, teamId: String? = nil) -> ChannelSession {
        let channel = openedChannels[sessionId].flatMap { $0.loadError == nil ? $0 : nil } ?? {
            let fresh = ChannelSession(token: token, teamId: teamId ?? selectedTeam?.id ?? "", channelId: sessionId, title: title)
            // The list row's icon shows at once; the chat's own load keeps it current.
            let row = channels.first { $0.sessionId == sessionId }
            fresh.faces = row?.faces ?? []
            fresh.groupPhoto = row?.groupPhoto
            fresh.botId = row?.botId
            return fresh
        }()
        // Who is signed in may have loaded since the chat was first opened.
        channel.viewerId = userId
        channel.me = me
        openedChannels[sessionId] = channel
        return channel
    }

    /// The Bot each loaded thread works for, as Desktop decides it (#2341).
    private var botOwners: [String: String] { ConversationNesting.botOwners(conversations + bots) }

    /// What Tasks lists, by latest activity: no Bot, and nothing a Bot dispatched
    /// at any depth, which opens from the Bot's page instead (#2341).
    var listedConversations: [AgentConversation] {
        let owners = botOwners
        return conversations.filter { !$0.isBot && owners[$0.sessionId] == nil }
            .sorted { $0.lastActiveAt > $1.lastActiveAt }
    }

    /// What Bots lists, newest first: every chat, and each Bot that has no 1:1 chat yet, by its face.
    private(set) var botsList: [AgentConversation] = []

    /// Rebuilt when the chats or Bots change, not on every read of a row.
    private func refreshBotsList() {
        let chatted = Set(channels.compactMap(\.botId))
        let unchatted = bots.filter { $0.isBot && !chatted.contains($0.sessionId) }
        botsList = (channels + unchatted).sorted { $0.lastActiveAt > $1.lastActiveAt }
        refreshBotRows()
    }

    /// The Bot a chat is the 1:1 of, or the Bot itself, when it is listed.
    func bot(of row: AgentConversation) -> AgentConversation? {
        guard let id = row.isBot ? row.sessionId : row.botId else { return nil }
        // The history first: a rename reloads it before the Bots listing.
        return historyById[id] ?? botsById[id]
    }

    /// A Bots row's name: a Bot's 1:1 chat is named after the Bot (#2668).
    func title(of row: AgentConversation) -> String {
        bot(of: row)?.displayTitle ?? row.displayTitle
    }

    /// A turn runs in this conversation, on any client.
    func inTurn(_ row: AgentConversation) -> Bool {
        guard row.isNativeRuntime else { return row.activeRun != nil }
        return observations.value(team: row.teamId ?? selectedTeam?.id ?? "", session: row.sessionId)?.turnActive == true
    }

    /// A question from the Bot or what it dispatched, then a turn, then an unread reply.
    func pinState(_ row: AgentConversation) -> BotWidgetSnapshot.State {
        let bot = row.isBot ? row : bot(of: row)
        let runs = bot.map { [$0] + threads(of: $0) } ?? []
        if runs.contains(where: \.isWaiting) { return .waiting }
        if runs.contains(where: inTurn) { return .running }
        let team = row.teamId ?? selectedTeam?.id ?? ""
        return unread.contains(team: team, session: row.sessionId) ? .unread : .read
    }

    /// The Bots the Home and Lock Screen widgets show (#5803): every Bots row with a Bot, no group chat.
    var widgetBots: [BotWidgetSnapshot.Bot] {
        guard let team = selectedTeam?.id else { return [] }
        // The widget lists an end-to-end encrypted team's Bots without a key too: both name them alike.
        let keeps = !TeamKeys.shared.encrypts(team)
        return botsList.compactMap { row in
            guard let bot = bot(of: row) else { return nil }
            return BotWidgetSnapshot.Bot(
                teamId: row.teamId ?? team, sessionId: row.sessionId, botId: bot.sessionId,
                name: keeps ? title(of: row) : String(localized: "Bot"),
                avatar: bot.avatar, avatarBackground: bot.avatarBackground, runtime: bot.agentRuntime,
                lastActiveAt: row.lastActiveAt, lastMessage: keeps ? row.lastMessage.flatMap { BotWidgetSnapshot.post($0.text, mine: $0.mine) } : nil,
                state: pinState(row))
        }
    }

    /// Hands the widgets what the Bots page shows now. The share extension lists Bots too, but never publishes.
    func publishWidgets(_ bots: [BotWidgetSnapshot.Bot]) {
        guard !isShareEntry else { return }
        BotWidgetSnapshot.write(bots: bots)
    }

    /// What a Bot dispatched itself: its direct threads, not Bots.
    func threads(of bot: AgentConversation) -> [AgentConversation] {
        threadsByParent[bot.sessionId] ?? []
    }

    /// Unread Tasks that ask for the viewer, as Desktop badges its Tasks page.
    /// Open questions count in the Inbox, not here (#2669).
    var unreadTaskCount: Int {
        let team = selectedTeam?.id ?? ""
        return listedConversations.filter {
            !$0.isWaiting && unread.contains(team: $0.teamId ?? team, session: $0.sessionId)
        }.count
    }

    // MARK: - Archive

    /// The viewer's archived conversations, newest archived first, a page at a time.
    private(set) var archived: [AgentConversation] = []
    private(set) var archivedFailed = false
    /// Whether the read that failed was a next page, so Retry repeats that read.
    private var archivedFailedMore = false
    private var archivedCursor: String?
    var archivedHasMore: Bool { archivedCursor != nil }

    func loadArchived(more: Bool = false) async {
        guard let team = selectedTeam?.id else { return }
        do {
            let page = try await NuphosAPI.conversations(
                token: token, teamId: team, cursor: more ? archivedCursor : nil, archived: true
            )
            guard team == selectedTeam?.id else { return }
            let seen = more ? Set(archived.map(\.sessionId)) : []
            archived = (more ? archived : []) + page.conversations.filter { !seen.contains($0.sessionId) }
            archivedCursor = page.hasMore ? page.nextCursor : nil
            archivedFailed = false
        } catch {
            guard team == selectedTeam?.id else { return }
            archivedFailed = true
            archivedFailedMore = more
        }
    }

    /// Repeats the archived read that failed. Rows still shown after a failed reopen
    /// do not make it a next page: that would append to them and keep them stale.
    func retryArchived() async {
        await loadArchived(more: archivedFailedMore)
    }

    func archive(sessionId: String, teamId: String?) async {
        guard let teamId = teamId ?? selectedTeam?.id else { return }
        let scope = workspaceScope
        do {
            try await AgentChatAPI.setArchived(token: token, teamId: teamId, sessionId: sessionId, archived: true)
            guard scope == workspaceScope else { return }
            removeFromList(sessionId)
            // An archived Bot comes back folded, as on Desktop.
            updateFolds { _ = $0.remove("bots:\(sessionId)") }
            // A Bot goes with its chat on the server, so the chats list drops it too.
            async let chats: () = loadChannels()
            async let archivedLoad: () = loadArchived()
            _ = await (chats, archivedLoad)
        } catch {
            rowActionFailed(error, scope: scope) { [weak self] in await self?.archive(sessionId: sessionId, teamId: teamId) }
        }
    }

    /// The backend also unwatches the threads below, on any page. Reloading
    /// replaces every row with what it did, as rename and runtime moves do,
    /// instead of repeating that cascade here.
    func setWatching(_ watching: Bool, conversation: AgentConversation) async {
        guard let teamId = conversation.teamId ?? selectedTeam?.id,
              watchChanges.insert(conversation.sessionId).inserted else { return }
        let scope = workspaceScope
        do {
            try await AgentChatAPI.setWatching(token: token, teamId: teamId, sessionId: conversation.sessionId, watching: watching)
            watchChanges.remove(conversation.sessionId)
            guard scope == workspaceScope else { return }
            // At once, so a failed read below leaves the row saying what was saved.
            if let index = conversations.firstIndex(where: { $0.sessionId == conversation.sessionId }) {
                conversations[index].watching = watching
            }
            await reload(afterChange: true)
        } catch {
            watchChanges.remove(conversation.sessionId)
            rowActionFailed(error, scope: scope) { [weak self] in await self?.setWatching(watching, conversation: conversation) }
        }
    }

    private func rowActionFailed(_ error: Error, scope: Int, retry: @escaping @MainActor () async -> Void) {
        guard scope == workspaceScope else { return }
        rowActionFailure = RowActionFailure(title: "Couldn't update task", message: error.localizedDescription) { [weak self] in
            guard self?.workspaceScope == scope else { return }
            await retry()
        }
    }

    /// Drops a chat that was archived. Reads already in flight are
    /// discarded so they cannot bring it back. Before the list has loaded,
    /// the discarded read is the load itself, so start it again.
    func removeFromList(_ sessionId: String) {
        conversations.removeAll { $0.sessionId == sessionId }
        if phase == .loaded { loadGeneration += 1 } else { Task { await reload() } }
    }

    // MARK: - Threads

    private static let foldedThreadsKey = "nuphos.agent.foldedThreads"
    /// Tasks rows folded by hand, per team. A row is open until folded.
    private var foldedThreads: [String: Set<String>] =
        (UserDefaults.standard.dictionary(forKey: AgentStore.foldedThreadsKey) as? [String: [String]] ?? [:])
            .mapValues(Set.init)

    /// The Tasks rows: agent-opened threads under the conversation that opened them.
    var nestedConversations: [NestedConversation] {
        let team = selectedTeam?.id ?? ""
        return ConversationNesting.nest(
            ConversationNesting.withProjects(listedConversations), folded: foldedThreads[team] ?? [],
            attention: { $0.isWaiting || self.unread.contains(team: $0.teamId ?? team, session: $0.sessionId) }
        )
    }

    /// The Bots rows: each chat or Bot, flat. What a Bot dispatched opens from its page (#3592).
    /// A pinned row sits in the pin shelf instead, as on Desktop; a search hides the shelf, so it lists them all.
    private(set) var nestedBots: [NestedConversation] = []

    func isFolded(_ sessionId: String) -> Bool {
        foldedThreads[selectedTeam?.id ?? ""]?.contains(sessionId) == true
    }

    // MARK: - Pins

    /// The viewer's favorites in this team, which Desktop pins Bots and chats into.
    private(set) var favorites: SidebarFavorites? { didSet { refreshPins() } }

    /// The pins the last launch showed, until the favorites are read (#5763).
    private var launchPins: [String]? { didSet { refreshPins() } }

    /// Pinned chats and Bots, in the order they were pinned or arranged.
    private var pinnedIds: [String] { favorites.map { $0.entries.compactMap(\.sessionId) } ?? launchPins ?? [] }
    private var pinnedSet: Set<String> = []

    /// The pin shelf above Bots: only Bots and chats pin; an older Task pin stays stored.
    private(set) var pins: [AgentConversation] = []

    func isPinned(_ row: AgentConversation) -> Bool { pinnedSet.contains(row.sessionId) }

    private func refreshPins() {
        pinnedSet = Set(pinnedIds)
        refreshBotRows()
    }

    /// The shelf and the rows under it, rebuilt when the Bots, the pins or the search change.
    private func refreshBotRows() {
        let rows = Dictionary(botsList.map { ($0.sessionId, $0) }, uniquingKeysWith: { first, _ in first })
        pins = pinnedIds.compactMap { rows[$0] }
        nestedBots = ConversationNesting.nest(search.isEmpty ? botsList.filter { !pinnedSet.contains($0.sessionId) } : botsList)
    }

    func loadFavorites() async {
        guard let team = selectedTeam?.id, let saved = try? await NuphosAPI.sidebarFavorites(token: token, teamId: team),
              team == selectedTeam?.id else { return }
        favorites = saved
    }

    /// Pins or unpins at once, then writes the whole list over the one on the
    /// server, reading it again when another client changed it meanwhile.
    func setPinned(_ pinned: Bool, _ row: AgentConversation) async {
        guard let team = selectedTeam?.id else { return }
        let scope = workspaceScope
        func apply(_ entries: [SidebarFavorites.Entry]) -> [SidebarFavorites.Entry] {
            let rest = entries.filter { $0.sessionId != row.sessionId }
            return pinned ? rest + [.init(label: title(of: row), href: "/teams/\(team)/agent/\(row.sessionId)")] : rest
        }
        favorites = SidebarFavorites(entries: apply(favorites?.entries ?? []), revision: favorites?.revision ?? 0)
        var lastError: Error?
        for _ in 0..<4 {
            do {
                let current = try await NuphosAPI.sidebarFavorites(token: token, teamId: team)
                let entries = apply(current.entries)
                try await NuphosAPI.saveSidebarFavorites(token: token, teamId: team, entries: entries, revision: current.revision)
                guard scope == workspaceScope else { return }
                favorites = SidebarFavorites(entries: entries, revision: current.revision + 1)
                return
            } catch { lastError = error }
        }
        guard scope == workspaceScope else { return }
        await loadFavorites()
        rowActionFailed(lastError ?? NuphosAPI.Failure.invalidResponse, scope: scope) { [weak self] in await self?.setPinned(pinned, row) }
    }

    func toggleFolded(_ sessionId: String) {
        updateFolds { if $0.remove(sessionId) == nil { $0.insert(sessionId) } }
    }

    private func updateFolds(_ change: (inout Set<String>) -> Void) {
        guard let team = selectedTeam?.id else { return }
        change(&foldedThreads[team, default: []])
        UserDefaults.standard.set(foldedThreads.mapValues(Array.init), forKey: Self.foldedThreadsKey)
    }

    func rename(_ conversation: AgentConversation, title: String) async {
        guard conversation.ownsChat, let teamId = conversation.teamId ?? selectedTeam?.id else { return }
        let scope = workspaceScope
        do {
            try await AgentChatAPI.rename(token: token, teamId: teamId, sessionId: conversation.sessionId, title: title)
            guard scope == workspaceScope else { return }
            await reload(afterChange: true)
        } catch {
            rowActionFailed(error, scope: scope) { [weak self] in await self?.rename(conversation, title: title) }
        }
    }

    /// While a Bot's first chat waits for the server, so a second tap makes no second one.
    private(set) var creatingBot = false

    /// A Bot's 1:1 chat, made the first time it is opened (#1691). Throws
    /// to the screen that asked, which says so and offers to try again.
    func botChannel(botId: String, beforeCreating: () throws -> Void = {}) async throws -> ChannelSession? {
        if let chat = channels.first(where: { $0.botId == botId }) { return channel(for: chat) }
        guard let teamId = selectedTeam?.id, !creatingBot else { return nil }
        creatingBot = true
        defer { creatingBot = false }
        // `channels` is the first 100 chats and may be a stale read: only the whole listing says there is none.
        if let chat = try await allChats(teamId: teamId).first(where: { $0.botId == botId }) {
            return channel(for: chat)
        }
        let scope = workspaceScope
        // A CarPlay caller can cancel or switch accounts during the paginated lookup.
        try beforeCreating()
        let id = try await AgentChatAPI.createBotChannel(token: token, teamId: teamId, botId: botId)
        guard scope == workspaceScope else { return nil }
        await loadChannels()
        let title = (conversations + bots).first { $0.sessionId == botId }?.displayTitle ?? ""
        return channel(sessionId: id, title: title, teamId: teamId)
    }

    /// "+" on Bots: makes the Bot with the picked name and face and returns
    /// its id. Throws to the New Bot sheet, which stays open.
    func createBot(title: String, avatar: String) async throws -> String? {
        guard let teamId = selectedTeam?.id else { return nil }
        let scope = workspaceScope
        let id = try await AgentChatAPI.createBot(token: token, teamId: teamId, title: title, avatar: avatar, runtime: newConversationRuntime)
        guard scope == workspaceScope else { return nil }
        await reload(afterChange: true)
        return id
    }

    /// New Group Chat: the chat, then its people and Bots, as Desktop's dialog adds them.
    /// Throws only when no chat was made, so the sheet keeps its name and picks. Once
    /// it exists the chat opens anyway, saying when anyone could not be added.
    func createGroupChat(title: String, people: [String], bots: [String]) async throws -> ChannelSession? {
        guard let teamId = selectedTeam?.id else { return nil }
        let scope = workspaceScope
        let id = try await AgentChatAPI.createChannel(token: token, teamId: teamId, group: true, title: title)
        let chat = channel(sessionId: id, title: title, teamId: teamId)
        var missed = false
        if !people.isEmpty {
            struct Invite: Encodable { let userIds: [String]; let grantComputerUse: Bool }
            do { _ = try await chat.access("POST", body: Invite(userIds: people, grantComputerUse: false)) } catch { missed = true }
        }
        for bot in bots {
            do { try await chat.addAgent(bot) } catch { missed = true }
        }
        guard scope == workspaceScope else { return nil }
        if missed { chat.notice = String(localized: "Some people or Bots couldn’t be added. Add them from Members.") }
        await loadChannels()
        return chat
    }

    /// "Make this a Bot" or "Turn into a Task". Whether it was saved.
    func setBot(_ bot: Bool, conversation: AgentConversation) async -> Bool {
        guard conversation.ownsChat, let teamId = conversation.teamId ?? selectedTeam?.id else { return false }
        let scope = workspaceScope
        do {
            try await AgentChatAPI.setBot(bot, token: token, teamId: teamId, sessionId: conversation.sessionId)
            guard scope == workspaceScope else { return false }
            await reload(afterChange: true)
            return true
        } catch {
            rowActionFailed(error, scope: scope) { [weak self] in _ = await self?.setBot(bot, conversation: conversation) }
            return false
        }
    }

    func unlinkParent(_ conversation: AgentConversation) async {
        guard conversation.ownsChat, let teamId = conversation.teamId ?? selectedTeam?.id else { return }
        let scope = workspaceScope
        do {
            try await AgentChatAPI.unlinkParent(token: token, teamId: teamId, sessionId: conversation.sessionId)
            guard scope == workspaceScope else { return }
            if let index = conversations.firstIndex(where: { $0.sessionId == conversation.sessionId }) {
                conversations[index].parentSessionId = nil
            }
        } catch {
            rowActionFailed(error, scope: scope) { [weak self] in await self?.unlinkParent(conversation) }
        }
    }

    // MARK: - Runtimes

    private(set) var runtimes: [RuntimeInstance] = []
    private(set) var runtimesLoaded = false
    private(set) var runtimesError: String?
    /// Usage by runtime id; missing while loading or when a lookup fails.
    private(set) var quotas: [String: RuntimeQuota] = [:]
    /// Remembered per team; an unavailable remembered choice means "pick
    /// again", never a silent switch to another account.
    private(set) var selectedRuntimeId: String?

    private func runtimeKey(for team: Team) -> String { "nuphos.agent.runtimeInstance.\(LaunchCache.accountKey(token)).\(team.id)" }

    var newConversationRuntime: RuntimeInstance? {
        if let selectedRuntimeId { return runtimes.first { $0.id == selectedRuntimeId && $0.isSelectable } }
        return RuntimeInstance.defaultPick(runtimes)
    }

    /// The remembered agent is offline, signed out or gone.
    var selectedRuntimeUnavailable: Bool {
        selectedTeam == nil || !runtimesLoaded || newConversationRuntime == nil
    }

    /// The workspace has a runtime to start a task on. New Task then asks for one
    /// ("Choose runtime") if the remembered one is unavailable.
    var canStartTask: Bool {
        selectedTeam != nil && runtimesLoaded && RuntimeInstance.defaultPick(runtimes) != nil
    }

    func selectRuntime(_ runtime: RuntimeInstance) {
        guard let team = selectedTeam else { return }
        selectedRuntimeId = runtime.id
        UserDefaults.standard.set(runtime.id, forKey: runtimeKey(for: team))
    }

    func loadRuntimes() async {
        guard let team = selectedTeam else { return }
        do {
            let next = try await NuphosAPI.runtimeInstances(token: token, teamId: team.id)
            guard !Task.isCancelled, selectedTeam?.id == team.id else { return }
            runtimes = next
            runtimesError = nil
            runtimesLoaded = true
        } catch {
            guard !Task.isCancelled, selectedTeam?.id == team.id else { return }
            runtimesError = error.localizedDescription
        }
    }

    private(set) var agentDevices: [AgentDevice] = []
    private(set) var agentDevicesError = false
    /// Desktop's Add computer offers a Box on the same two flags: the deployment makes
    /// Boxes, and the viewer is a team administrator.
    private(set) var canCreateBox = false
    /// The deployment makes Boxes, whoever the viewer is: a member is told only administrators rent one.
    private(set) var boxAvailable = false
    /// The team's devices have loaded at least once.
    private(set) var agentDevicesLoaded = false
    /// Successful device reads, so a page can tell one made since it opened from the list kept before.
    private(set) var agentDevicesReads = 0

    /// `metrics`: asks every online host to sample, which only a meters view needs.
    func loadAgentDevices(metrics: Bool = true) async {
        guard let team = selectedTeam else { return }
        struct Envelope: Decodable { let devices: [AgentDevice]; let boxAvailable: Bool?; let canCreateBox: Bool? }
        do {
            let query = (metrics ? [URLQueryItem(name: "metrics", value: "true")] : []) + [URLQueryItem(name: "teamId", value: team.id)]
            let data = try await AgentChatAPI.send("GET", "agent/devices", query: query, token: token, body: JSONValue?.none)
            let result = try JSONDecoder().decode(Envelope.self, from: data)
            guard !Task.isCancelled, selectedTeam?.id == team.id else { return }
            agentDevices = result.devices
            agentDevicesError = false
            canCreateBox = NewBox.offered(boxAvailable: result.boxAvailable, canCreateBox: result.canCreateBox)
            boxAvailable = result.boxAvailable == true
            agentDevicesLoaded = true
            agentDevicesReads += 1
        } catch {
            guard !Task.isCancelled, selectedTeam?.id == team.id else { return }
            agentDevicesError = true
        }
    }

    /// Reloads devices until cancelled: every 5s, but after 1s while a host
    /// has no fresh reading yet, since older hosts only start sampling once asked.
    func pollAgentDevices() async {
        for round in 0... {
            await loadAgentDevices()
            let settling = round < 5 && agentDevices.contains { $0.metricsStatus == "waiting" || $0.metricsStatus == "stale" }
            do { try await Task.sleep(for: .seconds(settling ? 1 : 5)) } catch { return }
        }
    }

    func loadQuotas() async {
        guard let team = selectedTeam,
              let list = try? await NuphosAPI.runtimeQuotas(token: token, teamId: team.id) else { return }
        // Only a runtime with free credit is asked for its model, all at once.
        var spent = list.filter { !$0.reportsFreeCredit }
        await withTaskGroup(of: RuntimeQuota.self) { group in
            for quota in list where quota.reportsFreeCredit {
                group.addTask { [self] in quota.spent(by: await runtimeModel(team: team.id, runtime: quota.runtimeId)) }
            }
            for await quota in group { spent.append(quota) }
        }
        guard team.id == selectedTeam?.id else { return }
        quotas = Dictionary(spent.map { ($0.runtimeId, $0) }) { _, last in last }
    }

    private func runtimeModel(team: String, runtime: String) async -> String? {
        guard let data = try? await AgentChatAPI.send("GET", "teams/\(team)/agent-runtimes/\(runtime)/model-config",
                                                      token: token, body: Optional<Int>.none, timeout: 20) else { return nil }
        return (try? JSONDecoder().decode(SessionConfigState.self, from: data))?.model?.currentValue
    }

    private(set) var newModelConfig: SessionConfigState?
    private(set) var newModelError: String?
    private(set) var newModelSaving = false
    private var newModelRuntimeId: String?
    private var newModelRequest = UUID()
    /// Settings picked for the next new conversation; its first message carries them.
    private var newModelPick: [String: String] = [:]

    var canConfigureNewModel: Bool { newConversationRuntime != nil }

    var newModelTitle: String {
        if newModelRuntimeId == newConversationRuntime?.id, let newModelConfig { return newModelConfig.modelTitle }
        return "Model"
    }

    /// The faces this team can pick, or nil when they can't be read, so the pickers then list every bundled face.
    func pickableFaces() async -> Set<String>? {
        guard let team = selectedTeam?.id else { return nil }
        return try? await AgentChatAPI.botFaces(token: token, teamId: team)
    }

    /// Saves what changed in Edit Bot; the error says which part the server refused.
    func saveBot(_ botId: String, title: String?, face: (avatar: String, background: String)?, instructions: String?) async throws {
        guard let team = selectedTeam?.id else { return }
        if let title { try await AgentChatAPI.rename(token: token, teamId: team, sessionId: botId, title: title) }
        if let face { try await AgentChatAPI.setAvatar(token: token, teamId: team, sessionId: botId, avatar: face.avatar, background: face.background) }
        if let instructions {
            _ = try await AgentChatAPI.setBotInstructions(token: token, teamId: team, sessionId: botId, instructions: instructions)
        }
        await reload(afterChange: true)
    }

    /// Gives a Bot a photo for a face. It takes effect at once, without Edit Bot's Save, as on Desktop.
    /// Returns the URL the photo is served from.
    func uploadBotPhoto(_ botId: String, image: Data) async throws -> String {
        guard let team = selectedTeam?.id else { throw NuphosAPI.Failure.invalidResponse }
        let avatar = try await AgentChatAPI.uploadAvatar(token: token, teamId: team, sessionId: botId, image: image)
        await reload(afterChange: true)
        return avatar
    }

    func loadNewModelConfig() async {
        guard let team = selectedTeam, let runtime = newConversationRuntime, canConfigureNewModel else {
            newModelConfig = nil
            newModelError = nil
            return
        }
        if newModelRuntimeId != runtime.id {
            newModelConfig = nil
            newModelError = nil
            newModelPick = [:]
            newModelRuntimeId = runtime.id
        }
        let request = UUID()
        newModelRequest = request
        do {
            let data = try await AgentChatAPI.send("GET", "teams/\(team.id)/agent-runtimes/\(runtime.id)/model-config",
                query: newModelPick.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) },
                token: token, body: Optional<Int>.none, timeout: 20)
            let config = try JSONDecoder().decode(SessionConfigState.self, from: data)
            guard newModelRequest == request, selectedTeam?.id == team.id, newConversationRuntime?.id == runtime.id else { return }
            newModelConfig = config
            newModelError = config.options.isEmpty ? "No models available. Try again." : nil
        } catch {
            guard newModelRequest == request, selectedTeam?.id == team.id, newConversationRuntime?.id == runtime.id,
                  !Task.isCancelled else { return }
            newModelError = error.localizedDescription
        }
    }

    func setNewModelConfig(configId: String, value: String) async {
        guard !newModelSaving, canConfigureNewModel else { return }
        newModelSaving = true
        defer { newModelSaving = false }
        newModelPick[configId] = value
        await loadNewModelConfig()
    }

    private func resetTeamScopedState() {
        workspaceScope += 1
        rowActionFailure = nil
        newModelRequest = UUID()
        newModelRuntimeId = nil
        newModelConfig = nil
        newModelError = nil
        newModelPick = [:]
        credentials.reset()
        channels = []
        bots = []
        favorites = nil
        launchPins = nil
        archived = []
        archivedFailed = false
        archivedFailedMore = false
        archivedCursor = nil
        runtimes = []
        agentDevices = []
        agentDevicesError = false
        canCreateBox = false
        boxAvailable = false
        agentDevicesLoaded = false
        runtimesLoaded = false
        quotas = [:]
        selectedRuntimeId = selectedTeam.flatMap { UserDefaults.standard.string(forKey: runtimeKey(for: $0)) }
    }
    var search = "" {
        didSet {
            guard search != oldValue else { return }
            refreshBotRows()
            scheduleSearch()
        }
    }

    private let loadsHistory: Bool
    let token: String
    private var sharingOwner: SharedShareSession.Owner
    private var isShareEntry = false
    let unread: ConversationUnread
    let observations: RuntimeObservations

    private var searchTask: Task<Void, Never>?
    private var loadGeneration = 0

    /// What a conversation is doing, as its row and a Bot's details show it.
    func indicator(for row: AgentConversation, team: String) -> ConversationIndicator {
        let unread = unread.contains(team: team, session: row.sessionId)
        guard row.isNativeRuntime else { return row.isWaiting ? .waiting : row.activeRun != nil ? .turn : unread ? .unread : .none }
        return ConversationIndicator(observations.value(team: team, session: row.sessionId), unread: unread, waiting: row.isWaiting)
    }

    /// The title of one of the viewer's Bots or tasks the store has loaded.
    func title(ofSession sessionId: String) -> String? {
        (botsById[sessionId] ?? historyById[sessionId])?.title
    }

    /// The viewer's own sessions whose title or first message contains
    /// `query`, newest first, other than `excluded` — what an `@` offers.
    /// The viewer's own Bots and Tasks, every page, listed before an `@` so typing only filters them.
    private var mentionable: (teamId: String, rows: [AgentConversation])?

    /// What an `@` offers in `teamId`, but `excluded`; nil until listed once.
    func mentionableSessions(teamId: String, excluding excluded: String?) -> [AgentConversation]? {
        guard let mentionable, mentionable.teamId == teamId else { return nil }
        return mentionable.rows.filter { $0.sessionId != excluded }
    }

    /// Lists them again, in the background of a composer that has appeared.
    func loadMentionableSessions(teamId: String) async {
        var rows: [AgentConversation] = []
        var cursor: String?
        var seen: Set<String> = []
        while loadsHistory {
            guard let page = try? await NuphosAPI.conversations(token: token, teamId: teamId, cursor: cursor, limit: 100) else { return }
            rows += page.conversations
            guard page.hasMore, let next = page.nextCursor, seen.insert(next).inserted else { break }
            cursor = next
        }
        mentionable = (teamId, rows)
    }

    // MARK: - Composer settings (IAM + permission mode)

    private var permissionModeKey: String { "nuphos.agentPermissionMode.\(LaunchCache.accountKey(token))" }

    private var credentials = CredentialDraft()
    var credentialCatalog: CredentialCatalog? { credentials.catalog }
    var credentialCatalogError: String? { credentials.error }
    var credentialsReady: Bool { credentials.isReady }
    /// What a new conversation starts with.
    var credentialSelection: CredentialSelection {
        get { credentials.selection }
        set { credentials.selection = newValue }
    }
    /// Nothing stored yet means Full Access; anything unreadable fails safe
    /// to Auto Mode.
    var permissionMode: PermissionMode = .bypass {
        didSet { UserDefaults.standard.set(permissionMode.rawValue, forKey: permissionModeKey) }
    }

    /// Loads the IAM catalog for the selected team (cached per team).
    func loadCredentialOptions(force: Bool = false) async {
        guard let team = selectedTeam, force || credentialCatalog == nil else { return }
        let load = credentials.begin()
        do {
            credentials.finish(load, with: .success(try await NuphosAPI.credentialOptions(token: token, teamId: team.id)))
        } catch {
            guard !Task.isCancelled else { return }
            credentials.finish(load, with: .failure(error))
        }
    }

    /// The signed-in user, for sessions to label what they send.
    var me: ChatMessage.Sender?
    /// The signed-in person's id: whose computers open their desktop from the Runtimes page.
    var userId: String?

    init(token: String, loadsHistory: Bool = true) {
        self.loadsHistory = loadsHistory
        self.token = token
        sharingOwner = SharedShareSession.Owner(token: token)
        unread = ConversationUnread.forAccount(token)
        observations = RuntimeObservations.forAccount(token)
        if let stored = UserDefaults.standard.string(forKey: permissionModeKey) {
            permissionMode = stored == PermissionMode.bypass.rawValue ? .bypass : .auto
        }
        unread.markRead = { team, session, seq in
            try? await AgentChatAPI.markRead(token: token, teamId: team, sessionId: session, seq: seq)
        }
        unread.probe = { team, session in
            _ = try? await NuphosAPI.conversationDetail(token: token, teamId: team, sessionId: session, tail: 1)
        }
        // The list the last launch showed, until `loadTeams` refreshes it.
        if let cached = LaunchCache.read(LaunchCache.Agents.self), cached.accountKey == LaunchCache.accountKey(token) {
            selectedTeam = cached.team
            conversations = cached.conversations
            if let channels = cached.channels, let bots = cached.bots {
                self.channels = channels
                self.bots = bots
                channelsLoaded = true
            }
            launchPins = cached.pins
            // A property observer does not run for what an initializer sets.
            reindexConversations()
            reindexBots()
            refreshBotsList()
            refreshPins()
            selectedRuntimeId = UserDefaults.standard.string(forKey: runtimeKey(for: cached.team))
            phase = .loaded
        }
    }

    // MARK: - Teams

    /// The load in flight: the home shell and a page that asks at the same time share it.
    private var teamsLoad: Task<Void, Never>?

    /// Loads teams and picks the last-used one (or the first). Reloads the
    /// list if the selection changed.
    func loadTeams() async {
        if let teamsLoad { return await teamsLoad.value }
        let load = Task { await loadTeamsNow() }
        teamsLoad = load
        await load.value
        teamsLoad = nil
    }

    /// Not tied to the caller: a page that leaves mid-load no longer cancels it into an error (#3620).
    private func loadTeamsNow() async {
        teamsPhase = .loading
        do {
            let firstLoad = self.teams.isEmpty
            let teams = try await NuphosAPI.teams(token: token)
            self.teams = teams
            teamsPhase = .loaded
            settleChats()
            let remembered = UserDefaults.standard.string(forKey: lastTeamKey)
            let pick = teams.first { $0.id == remembered } ?? teams.first
            if pick != selectedTeam || phase == .idle {
                selectedTeam = pick
                resetTeamScopedState()
                await reload()
            } else if firstLoad || isFailed {
                // Showing the launch cache, or a failed list: read it again.
                await reload()
            }
        } catch {
            teamsPhase = .failed(error.localizedDescription)
            if teams.isEmpty && conversations.isEmpty { phase = .failed(error.localizedDescription) }
        }
    }

    /// What the device keeps follows the teams just read, and what a chat has said of its team since.
    private func settleChats() {
        guard teamsPhase == .loaded else { return }
        for team in teams where team.encryption != nil { TeamKeys.shared.markEncrypted(team.id) }
        LaunchCache.settle(Set(teams.map(\.id).filter { !TeamKeys.shared.encrypts($0) }), token: token)
    }

    func select(team: Team) {
        guard team != selectedTeam else { return }
        selectedTeam = team
        Analytics.shared.track("team_switched", teamID: team.id)
        UserDefaults.standard.set(team.id, forKey: lastTeamKey)
        resetTeamScopedState()
        Task { await reload() }
    }

    func bindSharingLogin(_ loginID: UUID, token: String) {
        guard self.token == token, !isShareEntry, sharingOwner.bindVerified(loginID) else { return }
        publishSharingContext()
    }

    private func publishSharingContext() {
        guard !isShareEntry, let team = selectedTeam else { return }
        sharingOwner.update(.init(teamID: team.id))
    }

    /// Strictly the containing app's workspace: no fallback to the first team,
    /// and no conversation/favorites/history request here. The share extension
    /// reads only its chats and Bots after this, to share to a Bot (#5732).
    func prepareForSharing(_ lease: SharedShareSession.Record) async throws {
        isShareEntry = true
        guard let context = lease.context else { throw SharedShareSession.Failure.workspace }
        try SharedShareSession.validate(lease)
        let teams = try await NuphosAPI.teams(token: token)
        try SharedShareSession.validate(lease)
        guard let team = teams.first(where: { $0.id == context.teamID }) else { throw SharedShareSession.Failure.workspace }
        self.teams = teams; teamsPhase = .loaded; selectedTeam = team
        resetTeamScopedState()
        phase = .loaded
    }

    // MARK: - Conversations

    /// The whole list, replacing whatever is shown. Keeps the old rows visible
    /// while loading so a refresh does not flash empty.
    /// A failure keeps a list already on screen and reports it instead.
    /// `afterChange`: the read follows a change that was saved.
    func reload(afterChange: Bool = false) async {
        guard let team = selectedTeam else {
            conversations = []
            phase = teamsPhase == .loaded ? .loaded : phase
            return
        }
        if !loadsHistory {
            phase = .loaded
            await loadRuntimes()
            return
        }
        loadGeneration += 1
        let generation = loadGeneration
        let shown = phase
        if conversations.isEmpty { phase = .loading }
        async let runtimesLoad: () = loadRuntimes()
        async let channelsLoad: () = loadChannels()
        async let pinsLoad: () = loadFavorites()
        async let archivedLoad: () = loadArchived()

        do {
            let rows = try await listConversations(teamId: team.id)
            _ = await (runtimesLoad, channelsLoad, pinsLoad, archivedLoad)
            guard generation == loadGeneration else { return }
            if conversations != rows { conversations = rows }
            phase = .loaded
            settleChats()
            if search.isEmpty {
                let keeps = LaunchCache.keeps(team.id, token: token)
                LaunchCache.write(LaunchCache.Agents(
                    team: team, conversations: keeps ? rows : [], accountKey: LaunchCache.accountKey(token),
                    channels: keeps && channelsLoaded ? channels : nil, bots: keeps && channelsLoaded ? bots : nil,
                    pins: favorites.map { $0.entries.compactMap(\.sessionId) } ?? launchPins))
            }
        } catch {
            guard generation == loadGeneration else { return }
            // Cancelled (a page that went away): the list stays as it was (#3620).
            guard !Task.isCancelled else { phase = shown; return }
            guard phase == .loaded else {
                phase = .failed(error.localizedDescription)
                return
            }
            rowActionFailure = RowActionFailure(
                title: "Couldn't refresh tasks",
                message: afterChange ? "Your change was saved, but the list could not refresh." : error.localizedDescription,
                retry: { [weak self] in await self?.reload() }
            )
        }
    }

    private var isFailed: Bool {
        if case .failed = phase { true } else { false }
    }

    /// Every page of the agents the viewer owns or was invited to, newest
    /// activity first, as the Desktop sidebar lists them (#4601). A page is a
    /// transport bound, never a limit on the list: Tasks leaves Bots and their
    /// work out afterwards, which can leave a page with nothing to show.
    /// Rows can repeat across pages because the cursor is a timestamp.
    private func listConversations(teamId: String) async throws -> [AgentConversation] {
        var rows: [AgentConversation] = []
        var listed: Set<String> = []
        for scope in ["mine", "shared"] {
            var cursor: String?
            var cursors: Set<String> = []
            repeat {
                let page = try await NuphosAPI.conversations(
                    token: token, teamId: teamId, cursor: cursor, limit: 100, search: search, scope: scope
                )
                for row in page.rows where listed.insert(row.sessionId).inserted { rows.append(row) }
                cursor = page.nextCursor
                if let cursor, !cursors.insert(cursor).inserted { throw NuphosAPI.Failure.invalidResponse }
            } while cursor != nil
        }
        // Ties keep the server's order. A dictionary's changed from one read to the next,
        // moving a row under a tap so the other one opened (#4732).
        return rows.sorted { $0.lastActiveAt > $1.lastActiveAt }
    }

    /// A live session for an existing conversation, already loading. The
    /// load belongs to the session, not to the view showing it, so a view
    /// SwiftUI cancels or keeps cannot leave it unloaded. A chat opened
    /// recently comes back as it was and reads the conversation again.
    func session(for conversation: AgentConversation) -> ChatSession {
        let teamId = conversation.teamId ?? selectedTeam?.id ?? ""
        if let i = recentSessions.firstIndex(where: { $0.sessionId == conversation.sessionId && $0.teamId == teamId }) {
            let session = recentSessions.remove(at: i)
            if session.loadError == nil {
                recentSessions.insert(session, at: 0)
                Task { await session.revalidate() }
                return session
            }
        }
        let session = ChatSession(
            token: token,
            teamId: teamId,
            sessionId: conversation.sessionId,
            title: conversation.displayTitle,
            agentRuntime: conversation.agentRuntime,
            runtimeLabel: conversation.runtimeLabel,
            isBot: conversation.isBot
        )
        session.me = me
        session.userId = userId
        recentSessions.insert(session, at: 0)
        // A session still streaming stays, or reopening it would build a second one following the same run.
        // So does one with a message that is only here.
        if recentSessions.count > 20, let oldest = recentSessions.lastIndex(where: { !$0.streaming && !$0.holdsUnsent }) {
            recentSessions.remove(at: oldest)
        }
        Task { await session.load() }
        return session
    }

    /// A live session for a conversation known only by id — a plan's source
    /// conversation, for instance. Foreign sessions come back read-only.
    func session(sessionId: String, title: String, teamId: String? = nil) -> ChatSession {
        let session = ChatSession(token: token, teamId: teamId ?? selectedTeam?.id ?? "", sessionId: sessionId, title: title)
        session.me = me
        session.userId = userId
        Task { await session.load() }
        return session
    }

    /// A brand-new conversation for the selected team.
    /// Nil until the credential defaults are in place (or failed to load), so
    /// no entry point can start a conversation with nothing selected.
    func newSession() -> ChatSession? {
        guard let team = selectedTeam, credentialsReady else { return nil }
        let session = ChatSession.fresh(token: token, teamId: team.id)
        session.me = me
        session.userId = userId
        session.presetPermissionMode(permissionMode)
        session.credentialAccess = credentialSelection.isBlank ? nil : credentialSelection
        session.runtime = newConversationRuntime
        if newModelRuntimeId == newConversationRuntime?.id { session.presetSessionConfig(newModelConfig, pick: newModelPick) }
        return session
    }

    private var poller: Task<Void, Never>?
    /// When a refused poll last read the teams again.
    private var teamsRecheckedAt: ContinuousClock.Instant?

    /// Keeps the list fresh for as long as the store lives — also while
    /// a chat sits on top of the list — so replies running elsewhere (desktop,
    /// Slack, wake-ups) show up and clear, and coming back from a chat never
    /// shows a stale row. A view's `.task` would stop whenever a chat is
    /// pushed. iOS suspends it with the app.
    func startPolling() {
        guard loadsHistory else { return }
        guard poller == nil else { return }
        poller = Task { [weak self] in
            while !Task.isCancelled {
                guard let store = self else { return }
                await store.pollOnce()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private func pollOnce() async {
        // A failed list keeps polling too, so it comes back on its own.
        guard phase == .loaded || isFailed, let team = selectedTeam else { return }
        async let chats: () = loadChannels()
        let generation = loadGeneration
        do {
            let rows = try await listConversations(teamId: team.id)
            if generation == loadGeneration, !Task.isCancelled {
                if conversations != rows { conversations = rows }
                if isFailed { phase = .loaded }
            }
        } catch NuphosAPI.Failure.unauthorized {
            // A team that removed this account refuses every read, and nothing else reads the
            // teams again: this does, so the store leaves the team and every read of it stops.
            // A refusal from a team still listed changes nothing, so at most every 30 s.
            if teamsRecheckedAt.map({ ContinuousClock.now - $0 >= .seconds(30) }) ?? true {
                teamsRecheckedAt = .now
                await loadTeams()
            }
        } catch {}
        await chats
        // A Box still coming up lists no selectable runtime yet, and a host
        // that drops on its way can leave "getting ready" before any joins:
        // keep reading until one is, so Home reaches a usable state untouched.
        // A running Box counts whether or not its host is online, so a host
        // that comes back is seen. With no Box on its way nothing is awaited.
        // runtimesLoaded is not part of the check: a failed first load leaves
        // it false forever, and the poll should retry that load too. A device
        // list not loaded yet is read here, but only the devices: Home loads
        // it only from its empty state, which a listed but unselectable
        // runtime skips, and without a Box on its way there is nothing to wait for.
        if RuntimeInstance.defaultPick(runtimes) == nil {
            let waiting = agentDevices.contains(where: { ["creating", "connecting", "running"].contains($0.box?.state) })
            if waiting { await loadRuntimes() }
            if waiting || !agentDevicesLoaded { await loadAgentDevices(metrics: false) }
        }
    }

    /// Search is server-backed; debounce like the desktop (250 ms).
    private func scheduleSearch() {
        searchTask?.cancel()
        loadGeneration += 1 // Results for the old query are stale, including the load just cancelled.
        searchTask = Task {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await reload()
        }
    }
}
