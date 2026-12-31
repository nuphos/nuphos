import Foundation
import Observation
import SwiftUI
import os

/// One conversation's live state: the transcript, the reply being streamed,
/// approvals waiting on the user, queued messages, and the sync back to the
/// server. Mirrors the desktop's panel + main-process chat loop.
@Observable
final class ChatSession {
    // MARK: - Public state

    let sessionId: String
    let teamId: String
    private(set) var title: String
    private(set) var messages: [ChatMessage] = []
    /// A local send is an explicit navigation intent; server refreshes are not.
    private(set) var lastSubmittedRowID: String?
    /// Absolute transcript index of `messages[0]` (tail window).
    private(set) var baseIndex: Int = 0
    private(set) var transportStreaming = false
    /// Status line under the reply while nothing renderable has arrived.
    private(set) var phaseLabel: String?
    private(set) var error: String?
    private(set) var queued: [String] = []
    private(set) var isOwner = false
    /// The owner, or a teammate invited to manage: may switch the mode and the
    /// agent, change credentials, and archive.
    private(set) var manages = false
    var canManage: Bool { loaded && manages && !readOnly }
    private(set) var archives = false
    /// The owner archives it for everyone; someone else in a Task, for themselves.
    var canArchive: Bool { loaded && archives }
    /// Renaming, model settings and feedback stay with the owner.
    var ownsChat: Bool { loaded && isOwner && !readOnly }
    private(set) var readOnly = false { didSet { updateReactionViewer() } }
    private(set) var loaded = false
    /// On screen is the read this device kept, until a read of the server's lands: `load()`'s,
    /// or the idle poll's when that one is slow or failed. Nothing can be sent until then,
    /// so the kept read is never built on or written back.
    private(set) var fromDevice = false
    private(set) var loadError: String?
    /// True when `load()` was denied or returned 404 (e.g. viewing another member's
    /// unshared Bot): retrying or polling cannot succeed.
    private(set) var loadDenied = false
    /// The user asked for the stream to stop; suppresses error copy.
    private(set) var stoppedByUser = false
    /// Stop was sent; the runtime has not yet closed the turn.
    private(set) var isStopping = false
    /// Why the runtime refused the last Stop, until the alert is dismissed.
    /// Not a transcript row: one at the end is off screen to a reader of
    /// older messages, so the tap looked like it did nothing.
    var stopRefusal: String?
    /// Set when the runtime never heard the Stop and the server stopped the
    /// turn on its side, so the tap is answered rather than looking ignored.
    var stopNotice: String?
    /// New conversation: sent on the first POST. Existing: mirrors the
    /// server's bypass flag — change it with `setPermissionMode`.
    private(set) var permissionMode: PermissionMode = .auto
    /// Sent with each turn; nil keeps the conversation's stored choice.
    var credentialAccess: CredentialSelection?
    /// A Task under a Bot: its credentials, computers and permission mode are the Bot's.
    private(set) var followsBot = false
    /// New conversation: the runtime it starts on (nil lets the team default
    /// decide). Sent on the first PUT/POST only.
    var runtime: RuntimeInstance?
    /// Existing conversation: `nuphos` | `claude-code` | `codex` | `grok` | `antigravity` | `opencode` | `dsh`.
    private(set) var agentRuntime: String?
    private(set) var runtimeId: String? {
        didSet {
            // The runtime it left is no longer why anything failed, whoever moved it.
            if oldValue != runtimeId, AgentChatAPI.switchRuntimeErrors.contains(error ?? "") { error = nil }
        }
    }
    private(set) var runtimeLabel: String?
    /// Counts sends the server queued.
    private(set) var queuedSends = 0
    /// Pull requests and issues the agent linked to this conversation.
    private(set) var resources: [SessionResource] = []
    /// Invites, removals and runtime moves, refreshed with every detail read.
    private(set) var timelineEvents: [AgentConversationDetail.TimelineEvent] = []
    /// What each answered question still waits for, by request id, already phrased by the backend.
    private(set) var waitingAnswers: [String: String] = [:]
    private(set) var isBot = false
    /// Offered Share: a Task a person opened, as the server decides it.
    private(set) var shareable = false
    /// Files the agent sent the user here, read from the transfer store.
    private(set) var downloads: [TransferDownloadGroup] = []
    private(set) var isArchived = false
    /// Nil until read, or from a backend that predates watching.
    private(set) var isWatching: Bool?
    /// Model / effort / fast controls, for conversations on a native runtime.
    private(set) var sessionConfig: SessionConfigState?
    private(set) var sessionConfigError: String?
    private(set) var sessionConfigSaving = false
    /// Choices held until the reply ends. Kept on disk, so quitting before then does not drop them (#5613).
    private(set) var pendingModelSettings: [String: String] = [:] {
        didSet {
            guard pendingModelSettings != oldValue, let data = try? JSONEncoder().encode(pendingModelSettings) else { return }
            LaunchCache.storePick(data, for: sessionId, token: token)
        }
    }
    private var sessionConfigRequest = UUID()

    private(set) var initialModelTitle: String?
    /// Settings picked before this conversation existed; the first message carries them.
    private var initialSessionConfig: [String: String]?
    func presetSessionConfig(_ config: SessionConfigState?, pick: [String: String]) {
        initialModelTitle = config?.modelTitle
        initialSessionConfig = pick.isEmpty ? nil : pick
    }

    /// Conversations on Claude Code / Codex, where the runtime holds the
    /// transcript and can take a message mid-turn.
    var isNativeRuntime: Bool {
        if let agentRuntime { return agentRuntime != "nuphos" }
        return runtime != nil
    }

    var runtimeDisplayName: String? {
        runtimeLabel ?? runtime?.label ?? agentRuntime.map { RuntimeInstance.Provider.name($0) }
    }

    private let observations: RuntimeObservations
    var runtimeObservation: RuntimeObservation? { observations.value(team: teamId, session: sessionId) }
    private(set) var liveToolOutput = LiveToolOutput()
    /// The run `liveToolOutput` was last read from.
    private var liveOutputStreamId: String?
    var isStreaming: Bool { isNativeRuntime ? runtimeObservation?.executing == true : transportStreaming }
    /// The owner can open this conversation's desktop: its runtime is a Box or a
    /// Mac, and says it can show one or already does.
    var canOpenDesktop: Bool { ownsChat && runtimeObservation?.canOpenDesktop == true }
    func makeDesktop() -> DesktopSession { DesktopSession(teamId: teamId, sessionId: sessionId, token: token) }
    /// A shell on this conversation's computer; the backend checks the owner may open one there.
    func makeTerminal() -> TerminalSession { TerminalSession(teamId: teamId, sessionId: sessionId, token: token) }
    /// This conversation's whole dock on its owner's computer, mirrored for the phone.
    func dock() async throws -> DockState {
        try await AgentChatAPI.dock(token: token, teamId: teamId, sessionId: sessionId)
    }
    /// Closes a dock tab on the owner's computer.
    func closeDockTab(_ id: String) async throws {
        try await AgentChatAPI.closeDockTab(token: token, teamId: teamId, sessionId: sessionId, tab: id)
    }
    /// Opens a page in the owner's dock: a web address as a Browser tab, or a page by app path or key.
    @discardableResult
    func openDockTab(url: URL? = nil, href: String? = nil, page: String? = nil) async throws -> String {
        let team = teamId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? teamId
        var path = href
        if let url, var browser = URLComponents(string: "/teams/\(team)/browser") {
            browser.queryItems = [URLQueryItem(name: "url", value: url.absoluteString)]
            path = browser.string
        }
        return try await AgentChatAPI.openDockTab(token: token, teamId: teamId, sessionId: sessionId, href: path, page: page)
    }
    /// One request of a page on the owner's Mac or its network, fetched there for the phone.
    func dockFetch(_ request: DockFetchRequest) async throws -> DockFetchResponse {
        try await AgentChatAPI.dockFetch(token: token, teamId: teamId, sessionId: sessionId, request: request)
    }
    /// Shows a dock tab of any kind on the owner's computer.
    func focusDockTab(_ id: String) async throws {
        try await AgentChatAPI.focusBrowserTab(token: token, teamId: teamId, sessionId: sessionId, tab: id)
    }
    /// The team's pinned pages and chats, which the Mac's New Tab lists as Favorites.
    func favorites() async throws -> [SidebarFavorites.Entry] {
        try await NuphosAPI.sidebarFavorites(token: token, teamId: teamId).entries
    }
    /// A dock tab watched live from the Mac, through the desktop viewer.
    func makeLiveView(tab id: String, size: CGSize) -> DesktopSession {
        DesktopSession(teamId: teamId, sessionId: sessionId, token: token, browserTab: (id, size))
    }
    var runtimeStatus: String? {
        if submitting || awaitingAdmission { return String(localized: "Sending…") }
        guard isNativeRuntime, !isNew else { return nil }
        guard let runtimeObservation else { return String(localized: "Connection lost — runtime status unavailable") }
        return runtimeObservation.status
    }
    /// What the user just sent, shown as their bubble until the request is
    /// admitted; it goes back to the composer if the upload fails or is cancelled.
    struct Sending {
        let submission: ComposerSubmission
        let progress = Progress()
        fileprivate var task: Task<Void, Never>?
    }
    private(set) var sending: Sending?
    var submitting: Bool { sending != nil }
    func cancelSending() { sending?.task?.cancel() }
    private(set) var steeringPending = false
    /// This device's send has no runtime status yet. Only this turn's own
    /// runtime state clears it, so "Sending…" holds until the runtime's first
    /// status replaces it: another turn executing says nothing about this message.
    private var awaitingAdmission = false
    var canSteer: Bool { !readOnly && isNativeRuntime && allows("steer") && !allows("reply") && !steeringPending }
    var canReply: Bool { !readOnly && (!isNativeRuntime || allows("reply")) }
    var canCancel: Bool { !readOnly && !isStopping && (isNativeRuntime ? allows("cancel") : transportStreaming) }
    var canSubmit: Bool { loaded && !fromDevice && loadError == nil && !readOnly && failedSubmission == nil && !submitting && !awaitingAdmission && !steeringPending && (!isNativeRuntime || isNew || allows("send") || canReply || canSteer || runtimeMayAcceptLater) }
    /// A message the agent cannot take now still goes: it waits in the
    /// session queue, as on Desktop.
    private var runtimeMayAcceptLater: Bool { runtimeObservation?.mayAcceptLater ?? true }
    /// A send now waits in the session queue rather than starting a turn.
    var sendQueues: Bool { isNativeRuntime && !isNew && !allows("send") && !canReply && !canSteer && runtimeMayAcceptLater }
    /// This person's messages waiting in the session queue, in the order they run.
    private(set) var serverQueued: [AgentChatAPI.QueuedMessage] = []
    /// Bumped when this chat takes a message off the queue, and again when the
    /// take-back answers: a queue read that started before either answers from
    /// before the change and is dropped.
    @ObservationIgnored private var queueRevision = 0
    /// Take-backs whose DELETE has not answered: the server may not have
    /// applied them yet, so a queue read that answers meanwhile is dropped.
    @ObservationIgnored private var takeBacksInFlight = 0
    /// The agent's usage limit holding the queue, as the last read of it said.
    private(set) var queueHold: AgentChatAPI.QueueHold?
    /// Queued messages being steered into the running turn.
    private(set) var steeringQueued: Set<String> = []
    private func allows(_ action: String) -> Bool { runtimeObservation?.allows(action) == true }
    private func receiveRuntime(_ snapshot: JSONValue?, observedAt: TimeInterval) {
        observations.receive(snapshot, team: teamId, session: sessionId, observedAt: observedAt)
        // The reading kept, which may be newer than this one.
        guard let kept = runtimeObservation?.snapshot else { return }
        var pruned = liveToolOutput
        pruned.prune(kept)
        // Polls arrive every few seconds; only a change redraws what shows it.
        if pruned != liveToolOutput { liveToolOutput = pruned }
    }

    /// Changes the mode; for a conversation the server knows, that is a
    /// `PUT /agent/auto-mode/bypass` (the mode on the first POST is final).
    func setPermissionMode(_ mode: PermissionMode) {
        guard canManage else { return }
        let previous = permissionMode
        permissionMode = mode
        guard !isNew, previous != mode else { return }
        Task {
            do {
                try await AgentChatAPI.setBypass(token: token, sessionId: sessionId, bypass: mode == .bypass)
            } catch {
                permissionMode = previous
                self.error = error.localizedDescription
            }
        }
    }

    /// The picker's selection. An existing conversation's owner saves it at once, as the desktop's
    /// panel does, so an integration question it now covers is answered without another message;
    /// a new conversation sends it with its first one. Saves go out in order.
    func setCredentials(_ picked: CredentialSelection) {
        var selection = picked
        // An existing conversation's selection is stored even when it has none: only what changed is sent.
        if !isNew, selection.stored == nil { selection.stored = [] }
        credentialAccess = isNew && selection.isBlank ? nil : selection
        guard !isNew, isOwner else { return }
        let previous = credentialSave
        credentialSave = Task {
            await previous?.value
            do {
                try await AgentChatAPI.updateCredentials(token: token, teamId: teamId, sessionId: sessionId, selection: selection)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    @ObservationIgnored private var credentialSave: Task<Void, Never>?

    /// Initial mode for a new conversation (no server call).
    func presetPermissionMode(_ mode: PermissionMode) { permissionMode = mode }

    var isNew: Bool { messages.isEmpty && loaded }

    /// Re-reads the files the agent sent. Anyone who can read the conversation can list them.
    func refreshDownloads() async {
        guard messages.contains(where: { $0.role == .assistant }) else { return }
        struct List: Decodable { let groups: [TransferDownloadGroup] }
        guard let list: List = try? await WorkspaceAPI.request(transferPath + "/downloads", token: token) else { return }
        downloads = list.groups.filter { $0.expiresAt > .now && !$0.readyFiles.isEmpty }
    }

    /// A transfer group's files with fresh presigned URLs. Team-scoped, so it
    /// resolves both what the agent sent and what the user uploaded.
    func transferGroup(_ groupId: String) async throws -> TransferDownloadGroup {
        try await WorkspaceAPI.request("teams/\(teamId)/file-transfers/\(groupId)/download", token: token)
    }

    private var transferPath: String { "agent-sessions/\(sessionId)/teams/\(teamId)/file-transfers" }

    // MARK: - Private

    private let token: String
    private var streamTask: Task<Void, Never>?
    /// The stream only follows a run already going, so nothing is lost by closing it.
    private var following = false
    private var currentStreamId: String?
    private var transcriptSyncTask: Task<Void, Never>?
    private var lastSyncedSignature = 0
    /// The last message of the last full read, so the idle poll can tell
    /// from one message whether anything changed.
    private var serverTail: ServerTail?
    private var autoResumeAttempts = 0
    private var transcriptFullResend = false
    private var transcriptRebasedTo: Int?
    /// Where the reply being streamed sits, and the reducer writing it. They
    /// belong to the one stream a session runs at a time, so the scheduled
    /// flush can reach them between frames.
    private var streamAssistantIndex: Int?
    private var streamReducer: UIStreamReducer?
    private var backlog = StreamBacklog()
    private var backlogFlushTask: Task<Void, Never>?

    /// Applies frames the backlog handed back. More than one means a replay:
    /// work already over, so it lands as state rather than as animation.
    private func applyFrames(_ frames: [StreamBacklog.Frame]) {
        guard !frames.isEmpty else { return }
        withTransaction(Transaction(animation: frames.count > 1 ? nil : .default)) {
            for frame in frames {
                handle(frame: frame.value, type: frame.type)
            }
        }
        // A lone frame is the stream's head; the replay lands as a batch.
        if frames.count > 1 { revealAfterReplay() }
    }

    /// Set while opening a conversation re-attaches to its running turn. The
    /// stored transcript stops at the last user message — the turn lives only
    /// in the replay — so the view keeps it hidden until the replay lands,
    /// instead of showing the turn missing and then filling it in. Only the
    /// transcript waits: the session is `loaded`, so everything gated on that
    /// (permission mode, composer, idle poll) runs as usual.
    private(set) var awaitingReplay = false

    private func revealAfterReplay() {
        awaitingReplay = false
    }

    /// Held frames must never wait on a frame that may never come: a burst
    /// that stops — the replay caught up, the agent is thinking — lands on
    /// this timer instead.
    private func scheduleBacklogFlush() {
        backlogFlushTask?.cancel()
        guard let deadline = backlog.deadline else { backlogFlushTask = nil; return }
        backlogFlushTask = Task { @MainActor [weak self] in
            let wait = deadline.timeIntervalSinceNow
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            guard let self, !Task.isCancelled else { return }
            backlogFlushTask = nil
            applyFrames(backlog.framesDue(at: Date()))
        }
    }

    private func cancelBacklogFlush() {
        backlogFlushTask?.cancel()
        backlogFlushTask = nil
    }

    /// A run we aborted, or one whose stream ended or is gone. The conversation
    /// can go on naming it as active; neither the idle poll nor a reread
    /// attaches to it again, or each attach would end the same way (#5248).
    /// A connection that failed says nothing about the run, so it stays followable.
    private var endedStreamId: String?
    /// The server said it owns this transcript (native runtime or Slack);
    /// PUTs are pointless from then on.
    private var transcriptOwnedByServer = false

    /// `agentRuntime` / `runtimeLabel` / `isBot` are what the list already knows
    /// about the conversation; carrying them in means the chat can say which agent
    /// answers before its detail arrives, or if it never does. `load()` refines them.
    init(
        token: String,
        teamId: String,
        sessionId: String = UUID().uuidString.lowercased(),
        title: String = String(localized: "New task"),
        agentRuntime: String? = nil,
        runtimeLabel: String? = nil,
        isBot: Bool = false
    ) {
        self.token = token
        observations = RuntimeObservations.forAccount(token)
        self.teamId = teamId
        self.sessionId = sessionId
        reactions = MessageReactions(token: token, teamId: teamId, sessionId: sessionId)
        self.title = title
        self.agentRuntime = agentRuntime
        self.runtimeLabel = runtimeLabel
        self.isBot = isBot
        // The chat opens on its last read, as a messaging app does; `load()` reads it again.
        if let cached = NuphosAPI.cachedConversationDetail(token: token, sessionId: sessionId) {
            adopt(cached)
            messages = cached.messages
            loaded = true
            fromDevice = true
            // What the server sent is never written back to it.
            lastSyncedSignature = signature()
        }
        if let data = LaunchCache.chat("\(sessionId).model", token: token),
           let pending = try? JSONDecoder().decode([String: String].self, from: data) {
            pendingModelSettings = pending
        }
    }

    /// A brand-new conversation, not yet known to the server.
    static func fresh(token: String, teamId: String) -> ChatSession {
        let s = ChatSession(token: token, teamId: teamId)
        s.loaded = true
        s.isOwner = true
        s.manages = true
        s.archives = true
        return s
    }

    #if DEBUG
    /// Seeds a canned transcript for UI previews (`-preview-approval`).
    func seedForPreview(_ seeded: [ChatMessage]) {
        messages = seeded
        loaded = true
    }

    /// Lets a test show the stream error line without running a turn.
    func seedErrorForTesting(_ text: String?) { error = text }
    #endif

    // MARK: - Loading

    /// How many of the newest messages a read asks for: more once a jump went further back, so later
    /// reads keep what it found.
    private var tail = 100

    private func readTranscript() async throws -> AgentConversationDetail {
        try await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: sessionId, tail: tail)
    }

    /// The read a conversation opens on: far enough back for the message it is opened at, if it is still there.
    private func openingDetail() async throws -> AgentConversationDetail {
        let detail = try await readTranscript()
        guard let wanted = ChannelPostJump.shared.pending[sessionId], !Self.has(wanted, in: detail.messages) else { return detail }
        return await reachingBack(to: wanted, before: detail.messagesFirstIndex ?? 0) ?? detail
    }

    /// A longer read that has the message, or nil when it is gone or cannot be read. The server
    /// gives no more than the last size in one read.
    private func reachingBack(to messageId: String, before index: Int) async -> AgentConversationDetail? {
        var first = index
        for size in [300, 1_000] where first > 0 && size > tail {
            guard let older = try? await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: sessionId, tail: size) else { return nil }
            if Self.has(messageId, in: older.messages) {
                tail = size
                return older
            }
            first = older.messagesFirstIndex ?? 0
        }
        return nil
    }

    /// Whether the transcript as read has this message, sent on its own or into a running turn.
    func has(_ messageId: String) -> Bool { Self.has(messageId, in: messages) }

    private static func has(_ messageId: String, in messages: [ChatMessage]) -> Bool {
        messages.contains { message in
            message.id == messageId || message.parts.contains {
                if case .data(let part) = $0 { return part.name == "steering" && part.data["id"]?.stringValue == messageId }
                return false
            }
        }
    }

    /// Reads again, then further back, for a message not in the transcript as read. Only between
    /// turns: a running turn holds its place in the list. One that is gone or cannot be read leaves
    /// the transcript as it was.
    func loadBack(to messageId: String) async {
        guard !has(messageId), !streaming, !transportStreaming, var detail = try? await readTranscript() else { return }
        if !Self.has(messageId, in: detail.messages) {
            guard let older = await reachingBack(to: messageId, before: detail.messagesFirstIndex ?? 0) else { return }
            detail = older
        }
        guard !streaming, !transportStreaming else { return }
        adoptTranscript(from: detail)
    }

    /// Loads the tail of an existing conversation; if a reply is still
    /// running on the server, attaches to it.
    func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        // A reread that lands after this chat sent or changed is stale.
        let shown = loaded && loadError == nil ? signature() : nil
        do {
            let observedAt = ProcessInfo.processInfo.systemUptime
            let detail = try await openingDetail()
            if let shown, streaming || signature() != shown { return }
            setAsideUnsent(from: detail)
            fromDevice = false
            loadError = nil
            loadDenied = false
            serverTail = ServerTail(detail)
            adopt(detail)
            var msgs = detail.messages
            receiveRuntime(detail.runtimeState, observedAt: observedAt)
            Task { await refreshQueue() }
            Task { [weak self] in
                guard let self, canManage, let bypass = try? await AgentChatAPI.bypass(token: token, sessionId: sessionId) else { return }
                permissionMode = bypass ? .bypass : .auto
            }

            if let run = detail.activeRun, run.streamId != endedStreamId {
                // Whatever assistant content is stored may be stale; the
                // replay from frame 0 rebuilds it.
                if !isNativeRuntime, let lastUser = msgs.lastIndex(where: { $0.role == .user }) {
                    msgs = Array(msgs[...lastUser])
                }
                messages = msgs
                loaded = true
                // Only a chat with nothing on screen yet waits for the replay to show.
                awaitingReplay = shown == nil
                startTurn(TurnOptions(streamId: run.streamId, explicitResume: true, resumeFrom: 0))
                // A replay that never arrives must not hide the chat for good.
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(1.5))
                    self?.revealAfterReplay()
                }
            } else {
                messages = msgs
                loaded = true
            }
            lastSyncedSignature = signature()
            Task { await refreshResourcesAndDownloads() }
            if isNativeRuntime, !transportStreaming { Task { await refreshSessionConfig() } }
        } catch {
            // Cancelled (the view left, the app left the foreground): not a
            // failure, and not loaded, so the next read loads.
            guard !Task.isCancelled, !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return }
            // A failed reread keeps the transcript already shown.
            guard !loaded || loadError != nil else { return }
            loadDenied = Self.isAccessDenied(error)
            loadError = error.localizedDescription
            loaded = true
        }
    }

    private static func isAccessDenied(_ error: Error) -> Bool {
        switch error {
        case NuphosAPI.Failure.http(let code, _) where code == 403 || code == 404: return true
        case NuphosAPI.Failure.unauthorized: return true
        default: return false
        }
    }

    /// What a read says about the conversation, short of acting on it: the read
    /// itself and the last one kept on this device both show it so.
    private func adopt(_ detail: AgentConversationDetail) {
        isBot = detail.avatar != nil && !detail.isChannel
        shareable = detail.shareable ?? !isBot
        baseIndex = detail.messagesFirstIndex ?? 0
        readOnly = detail.readOnly ?? true
        isOwner = detail.isOwner ?? false
        manages = detail.canManage ?? isOwner
        archives = detail.canArchive ?? manages
        adoptRuntime(from: detail)
        followsBot = detail.followsBot
        // Nothing stored is stored too: the server reads every kind left unset as team-wide (#4034).
        credentialAccess = CredentialSelection(json: detail.credentialAccess ?? .object([:]))
    }

    /// One read at a time: a second one would replay the same run again.
    private(set) var loading = false

    /// A turn this device started is still streaming into this session.
    var streaming: Bool { streamTask != nil || submitting }

    /// A message waiting here, or left by a failed turn the server is not known to have stored: letting the chat go loses it.
    var holdsUnsent: Bool { !queued.isEmpty || failedSubmission != nil || (error != nil && signature() != lastSyncedSignature) }

    /// A reopened chat keeps showing what it has while this reads it again,
    /// unless its own turn is still streaming into it.
    func revalidate() async {
        guard !streaming else { return }
        await load()
    }

    // MARK: - Sending

    /// Sends `text`, or queues it while a reply is streaming.
    func send(_ text: String) {
        send(ComposerSubmission(text: text, attachments: []))
    }

    /// The secure input card's answer, as on the desktop: the value goes
    /// straight to a file on the agent's runtime, and the reply names only
    /// the file's path. The value is never kept, logged or put in the transcript.
    /// A card with several fields saves one file each, in order, and names them all in one reply.
    func provideSecret(_ values: [String], for part: ChatPart.ToolPart) async throws {
        guard let request = part.secretRequest else { return }
        let names = request.fields?.map(\.name) ?? [request.name]
        guard values.count == names.count else { return }
        var saved: [(name: String, path: String)] = []
        for (name, value) in zip(names, values) {
            saved.append((name, try await AgentChatAPI.saveSecret(token: token, teamId: teamId, sessionId: sessionId, name: name, value: value)))
        }
        let reply = request.fields == nil
            ? ChatPart.ToolPart.secretSavedReply(request.name) + saved[0].path
            : ChatPart.ToolPart.secretFieldsSavedReply(request.name, saved: saved)
        try? await AgentChatAPI.resolveDecision(token: token, teamId: teamId, sessionId: sessionId, requestId: part.decisionRequestId)
        send(reply)
    }

    /// The first reply after the message that asked, if anyone replied yet.
    func reply(after messageId: String) -> String? {
        guard let i = messages.lastIndex(where: { $0.id == messageId }),
              let reply = messages[(i + 1)...].first(where: { $0.role == .user }) else { return nil }
        return reply.parts.compactMap { if case .text(let t) = $0 { t.text } else { nil } }.joined()
    }

    /// Sends text plus attachments. Runtime agents get every attachment from
    /// the transfer store, so the chat request stays small. The built-in agent
    /// still reads photos inline for vision; its files upload first.
    func send(_ submission: ComposerSubmission) {
        let trimmed = submission.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let attachments = submission.attachments
        guard !trimmed.isEmpty || !attachments.isEmpty, !readOnly else { return }
        guard canSubmit else { return }
        promptSuggestion = nil
        if canSteer {
            guard attachments.isEmpty else { error = "Send attachments after this turn; steering currently accepts text."; return }
            steeringPending = true
            Task { await steer(submission, text: trimmed) }
            return
        }
        if transportStreaming && !isNativeRuntime {
            if !trimmed.isEmpty {
                queued.append(trimmed)
                Analytics.shared.track("agent_message_queued", teamID: teamId)
            }
            return
        }
        var parts: [ChatPart] = []
        if !trimmed.isEmpty { parts.append(.text(.init(text: trimmed, state: .done))) }
        let uploads = isNativeRuntime ? attachments : attachments.filter { !$0.isImage }
        if !isNativeRuntime {
            for a in attachments {
                if let url = a.dataURL {
                    parts.append(.file(.init(mediaType: "image/jpeg", filename: a.name, url: url)))
                }
            }
        }
        error = nil
        sending = Sending(submission: submission)
        let progress = sending!.progress
        sending?.task = Task {
            do {
                if !uploads.isEmpty {
                    let upload = try await WorkspaceAPI.upload(token: token, team: teamId, attachments: uploads, progress: progress)
                    parts.append(isNativeRuntime ? upload.part : .text(.init(text: upload.instruction, state: .done)))
                }
                try Task.checkCancellation()
                sending = nil
                let message = ChatMessage(role: .user, parts: parts)
                await dispatch(message, title: trimmed.isEmpty ? (attachments.first?.name ?? "Attachment") : trimmed,
                               submission: submission)
            } catch {
                sending = nil
                if !Task.isCancelled { self.error = error.localizedDescription }
                unsent.append(submission)
            }
        }
    }

    /// Messages the server does not have, offered one at a time.
    var unsent: [ComposerSubmission] = []
    var failedSubmission: ComposerSubmission? { unsent.first }
    /// The unsent message the composer takes back for editing.
    var editingSubmission: ComposerSubmission?

    /// Sends the unsent message again as it was.
    func retryFailed() {
        // The others wait aside: one still shown would refuse this send.
        let all = unsent
        unsent = []
        guard let submission = all.first, canSubmit else { unsent = all; return }
        error = nil
        send(submission)
        unsent += all.dropFirst()
    }

    /// The signed-in person's id: whose prompts a failed turn's Retry may resend.
    var userId: String? { didSet { updateReactionViewer() } }
    /// The messages' reactions as shown, with the viewer's own changes while they save.
    let reactions: MessageReactions

    /// Anyone who may send here may react; a read-only viewer only sees the reactions.
    private func updateReactionViewer() {
        reactions.viewer = readOnly ? nil : userId.map { MessageReaction.Reactor(type: "user", id: $0, name: me?.name ?? "") }
    }

    /// The latest failed turn's line and the prompt Retry resends, while it can be sent.
    var failedTurn: (rowId: String, prompt: String)? {
        guard !isStreaming, canSubmit else { return nil }
        return ChatRow.failedTurn(in: messages, userId: userId, foreignChat: !isOwner)
    }

    /// Sends the failed turn's prompt again, as the composer would.
    func retryFailedTurn() {
        guard let prompt = failedTurn?.prompt else { return }
        send(prompt)
    }

    /// Moves the unsent message back into the composer.
    func editFailed() {
        guard !unsent.isEmpty else { return }
        let submission = unsent.removeFirst()
        error = nil
        editingSubmission = submission
    }

    /// Only restore a request rejected before admission, never a resumed turn.
    /// Left in the transcript, a message the server never stored would ride
    /// along with the next send, which the server refuses as a batch.
    private func rejectUnadmittedSubmission(_ pending: (id: String, submission: ComposerSubmission)?) {
        guard let pending else { return }
        unsent.append(pending.submission)
        messages.removeAll { $0.id == pending.id }
    }

    /// The message of the latest turn, if that turn failed.
    @ObservationIgnored private var failedSend: (id: String, submission: ComposerSubmission)?

    /// A failed turn can leave a message the server never stored. Before the server's history
    /// replaces this one, that message moves out of it, to be retried or edited.
    private func setAsideUnsent(from detail: AgentConversationDetail) {
        // One older than the messages read is not known to be missing.
        guard let failedSend, let index = messages.lastIndex(where: { $0.id == failedSend.id }),
              baseIndex + index >= detail.messagesFirstIndex ?? 0,
              !detail.messages.contains(where: { $0.id == failedSend.id }) else { return }
        rejectUnadmittedSubmission(failedSend)
    }

    private func showQueued(_ item: AgentChatAPI.QueuedMessage) {
        serverQueued.removeAll { $0.id == item.id }
        serverQueued.append(item)
        Analytics.shared.track("agent_message_queued", teamID: teamId)
        Task { await refreshQueue() }
    }

    /// Reads the session queue: drops what the server ran or another device
    /// took back, and shows what still waits after a relaunch.
    func refreshQueue() async {
        guard isNativeRuntime, !isNew else { return }
        let revision = queueRevision
        guard let queue = try? await AgentChatAPI.queue(token: token, teamId: teamId, sessionId: sessionId),
              revision == queueRevision, takeBacksInFlight == 0 else { return }
        let mine = queue.messages.filter(\.mine)
        if mine != serverQueued { serverQueued = mine }
        if queue.held != queueHold { queueHold = queue.held }
    }

    /// Takes a waiting message back off the queue. Its turn may already have
    /// started (404); anything else leaves it waiting.
    @discardableResult
    func unqueue(_ id: String) async -> Bool {
        guard let index = serverQueued.firstIndex(where: { $0.id == id }) else { return false }
        queueRevision += 1
        takeBacksInFlight += 1
        // A read that started while the DELETE was on its way is dropped too.
        defer {
            takeBacksInFlight -= 1
            queueRevision += 1
        }
        let item = serverQueued.remove(at: index)
        do {
            try await AgentChatAPI.unqueue(token: token, teamId: teamId, sessionId: sessionId, messageId: id)
            return true
        } catch AgentChatAPI.Conflict.other(_, _, let status) where status == 404 {
            return false
        } catch {
            if !serverQueued.contains(where: { $0.id == item.id }) {
                serverQueued.insert(item, at: min(index, serverQueued.count))
            }
            self.error = "Couldn't take the message back. \(error.localizedDescription)"
            return false
        }
    }

    /// Sends a waiting message into the running turn; the server takes it off the queue.
    func steerQueued(_ id: String) async {
        guard canSteer, let item = serverQueued.first(where: { $0.id == id }), !steeringQueued.contains(id) else { return }
        steeringQueued.insert(id)
        defer { steeringQueued.remove(id) }
        let streamId = currentStreamId
        let assistantId = messages.last?.id
        do {
            let messageId = try await AgentChatAPI.steer(token: token, teamId: teamId, sessionId: sessionId, text: item.text, queuedId: id)
            queueRevision += 1
            serverQueued.removeAll { $0.id == id }
            Analytics.shared.track("agent_message_sent", teamID: teamId, properties: ["mode": "steer"])
            if currentStreamId == streamId, messages.last?.id == assistantId {
                appendSteering(id: messageId, text: item.text)
                lastSubmittedRowID = "steering.\(messageId)"
            }
        } catch {
            self.error = error.localizedDescription
            await refreshQueue()
        }
    }

    func removeQueued(at index: Int) {
        guard queued.indices.contains(index) else { return }
        queued.remove(at: index)
    }

    /// Hands a message to the running turn (`POST …/steer`). The runtime
    /// picks it up at its next prompt boundary; the transcript snapshot at
    /// the end of the turn shows it in place. The status that offered
    /// steering can be seconds old; the server decides from the live state,
    /// and a message it cannot steer waits in the queue for the next turn.
    private func steer(_ submission: ComposerSubmission, text: String) async {
        let streamId = currentStreamId
        let assistantId = messages.last?.id
        defer { steeringPending = false }
        do {
            let id = try await AgentChatAPI.steer(token: token, teamId: teamId, sessionId: sessionId, text: text)
            Analytics.shared.track("agent_message_sent", teamID: teamId, properties: ["mode": "steer"])
            if currentStreamId == streamId, messages.last?.id == assistantId {
                appendSteering(id: id, text: text)
                lastSubmittedRowID = "steering.\(id)"
            }
        } catch AgentChatAPI.Conflict.other(let code, _, _) where code == "runtime_steering_unavailable" {
            // The turn already ended: send it as a message; the server queues it if needed.
            await dispatch(text)
        } catch {
            self.error = error.localizedDescription
            unsent.append(submission)
        }
    }

    // MARK: - Model settings

    func refreshSessionConfig() async {
        // Reading model settings is allowed for conversation participants; writes remain owner-only.
        guard !isNew || isBot, isNativeRuntime, !sessionConfigSaving else { return }
        let request = UUID()
        sessionConfigRequest = request
        do {
            let incoming = try await AgentChatAPI.sessionConfig(token: token, teamId: teamId, sessionId: sessionId)
            guard sessionConfigRequest == request else { return }
            sessionConfig = incoming.retainingOptions(from: sessionConfig)
            sessionConfigError = nil
        } catch {
            guard sessionConfigRequest == request, !Task.isCancelled else { return }
            sessionConfigError = error.localizedDescription
        }
        await applyPendingModelSettings()
    }

    private func applyPendingModelSettings() async {
        guard ownsChat, !isStreaming, !sessionConfigSaving, sessionConfigError == nil,
              let config = sessionConfig, [.ready, .dormant].contains(config.status),
              !pendingModelSettings.isEmpty else { return }
        guard let next = config.nextSelection(in: &pendingModelSettings, streaming: isStreaming) else { return }
        await setSessionConfig(configId: next.id, value: next.value)
    }

    func setSessionConfig(configId: String, value: String) async {
        guard ownsChat, !sessionConfigSaving, sessionConfigError == nil, sessionConfig?.isEditable == true else { return }
        if isStreaming || sessionConfig?.status == .busy {
            pendingModelSettings[configId] = value
            return
        }
        sessionConfigSaving = true
        sessionConfigRequest = UUID()
        do {
            sessionConfig = try await AgentChatAPI.setSessionConfig(token: token, teamId: teamId, sessionId: sessionId, configId: configId, value: value)
            sessionConfigError = nil
        } catch {
            // Cancelled with the sheet that asked: not a failure, and nothing more to send.
            if Task.isCancelled { sessionConfigSaving = false; return }
            pendingModelSettings.removeAll()
            sessionConfigError = error.localizedDescription
        }
        sessionConfigSaving = false
        await applyPendingModelSettings()
    }

    func refreshResources() async {
        guard !isNew, let list = try? await AgentChatAPI.sessionResources(token: token, teamId: teamId, sessionId: sessionId) else { return }
        resources = list
    }

    /// The linked resources and the files the agent sent, read whenever this
    /// session takes in a transcript: on load and when a turn settles. Owned by
    /// the session like the load itself, so a view whose tasks stopped running
    /// cannot leave a chat without its file cards.
    private func refreshResourcesAndDownloads() async {
        await refreshResources()
        await refreshDownloads()
    }

    /// Moves this conversation to another agent, carrying its history.
    func move(to target: RuntimeInstance) async throws {
        guard canManage else { throw NuphosAPI.Failure.http(403, message: "Only the task owner can move it.") }
        // The server has no conversation yet (its first message was refused): the next send binds it.
        if isNew && !isBot && runtimeId == nil {
            runtime = target
            initialSessionConfig = nil
            initialModelTitle = nil
            if AgentChatAPI.switchRuntimeErrors.contains(error ?? "") { error = nil }
            return
        }
        let moved = try await AgentChatAPI.moveRuntime(token: token, teamId: teamId, sessionId: sessionId, runtimeId: target.id)
        runtimeId = moved.runtimeId
        runtimeLabel = moved.runtimeLabel
        agentRuntime = moved.agentRuntime
        // Model settings belonged to the agent it left.
        sessionConfigRequest = UUID()
        sessionConfig = nil
        sessionConfigError = nil
        pendingModelSettings = [:]
        await refreshSessionConfig()
    }

    // MARK: - Sharing

    /// `agent/conversations/:id/participants` and `…/access`. Every call
    /// answers with the whole access state; the backend lets only the owner
    /// change it.
    func access(_ method: String, _ path: String = "participants") async throws -> SessionAccess {
        try await access(method, path, body: Optional<Int>.none)
    }

    func access<B: Encodable>(_ method: String, _ path: String = "participants", body: B?) async throws -> SessionAccess {
        try await AgentChatAPI.access(method, path, body: body, token: token, teamId: teamId, sessionId: sessionId)
    }

    /// The answer to the last sign-in ask, shown under the line that offered it.
    struct SignInAsk: Equatable {
        let runtimeId: String
        let status: String
        let asked: Bool
    }

    private(set) var signInAsk: SignInAsk?

    /// Asks whoever can sign this conversation's agent in, and says whom it asked.
    func askSignIn(runtimeId: String) async {
        do {
            let name = try await AgentChatAPI.runtimeSignInAsk(token: token, teamId: teamId, runtimeId: runtimeId, sessionId: sessionId)
            signInAsk = SignInAsk(runtimeId: runtimeId, status: String(localized: "Asked \(name). You can send once they sign it in."), asked: true)
        } catch {
            signInAsk = SignInAsk(runtimeId: runtimeId, status: error.localizedDescription, asked: false)
        }
    }

    func teamMembers() async throws -> [TeamMember] {
        try await NuphosAPI.teamMembers(token: token, teamId: teamId, includeRemoved: false)
    }

    // MARK: - Archive

    func rename(_ name: String) async throws {
        guard ownsChat else { throw NuphosAPI.Failure.http(403, message: "Only the task owner can rename it.") }
        try await AgentChatAPI.rename(token: token, teamId: teamId, sessionId: sessionId, title: name)
        title = name
    }

    func setArchived(_ archived: Bool) async throws {
        guard canArchive else { throw NuphosAPI.Failure.http(403, message: "Only someone in the task can archive it.") }
        try await AgentChatAPI.setArchived(token: token, teamId: teamId, sessionId: sessionId, archived: archived)
        isArchived = archived
    }

    func setWatching(_ watching: Bool) async throws {
        try await AgentChatAPI.setWatching(token: token, teamId: teamId, sessionId: sessionId, watching: watching)
        isWatching = watching
    }

    private func dispatch(_ text: String) async {
        await dispatch(.user(text), title: text, submission: ComposerSubmission(text: text, attachments: []))
    }

    /// Who is signed in, shown on what they send until the server's own
    /// sender metadata for the message arrives.
    var me: ChatMessage.Sender? { didSet { updateReactionViewer() } }
    private(set) var sentHere: Set<String> = []

    private func dispatch(_ message: ChatMessage, title text: String, submission: ComposerSubmission? = nil) async {
        sentHere.insert(message.id)
        let wasEmpty = messages.isEmpty
        // Send intent, matching Desktop; this is not a successful agent outcome.
        Analytics.shared.track("agent_message_sent", teamID: teamId, properties: [
            "attachment_count": submission?.attachments.count ?? 0,
            "mode": "send",
        ])
        if wasEmpty { Analytics.shared.track("agent_chat_started", teamID: teamId) }
        if !isNativeRuntime, let i = messages.lastIndex(where: { $0.role == .assistant }) {
            messages[i].supersedePendingApprovals()
            messages[i].finalizeIncompleteTools()
        }
        messages.append(message)
        lastSubmittedRowID = "user.\(message.id)"
        if wasEmpty {
            title = text.count > 32 ? String(text.prefix(32)) + "…" : text
        }
        error = nil
        stoppedByUser = false

        // The chat endpoint persists the user message after admission. Avoid
        // writing an optimistic row that a size check or proxy can reject.
        startTurn(TurnOptions(
            streamId: newId(),
            submission: submission.map { (message.id, $0) },
            permissionMode: wasEmpty ? permissionMode.rawValue : nil,
            agentRuntime: wasEmpty ? runtime?.provider.rawValue : nil,
            runtimeId: wasEmpty ? runtime?.id : nil,
            initialSessionConfig: wasEmpty ? initialSessionConfig : nil
        ))
    }

    // MARK: - Approvals

    enum ApprovalDecision: Equatable {
        case once
        case deny
    }

    /// Answers an `approval-requested` tool call and resumes the turn.
    func decide(toolCallId: String, _ decision: ApprovalDecision) {
        guard canReply, let (mi, pi, part) = findTool(toolCallId) else { return }
        var updated = part
        updated.state = .approvalResponded
        updated.approval?.approved = decision != .deny
        updated.startedAt = Date.now.timeIntervalSince1970 * 1000
        messages[mi].parts[pi] = .tool(updated)
        error = nil

        startTurn(TurnOptions(streamId: newId(), continueAfterInterruption: true, resumeReason: "approval-decision"))
    }

    // MARK: - Plans

    func plan(_ planId: String) async throws -> Plan {
        try await AgentChatAPI.plan(token: token, teamId: teamId, planId: planId)
    }

    /// The backend wakes the agent once the approval completes the plan's gate.
    func approvePlan(_ planId: String) async throws -> Plan {
        let updated = try await AgentChatAPI.updatePlan(token: token, teamId: teamId, planId: planId, status: "approved")
        Analytics.shared.track("agent_plan_approved", teamID: teamId, properties: ["plan_id": planId])
        return updated
    }

    func rejectPlan(_ planId: String) async throws -> Plan {
        let updated = try await AgentChatAPI.updatePlan(token: token, teamId: teamId, planId: planId, status: "rejected")
        Analytics.shared.track("agent_plan_rejected", teamID: teamId, properties: ["plan_id": planId])
        return updated
    }

    func requestPlanChanges(_ reason: String) {
        send("Requested changes to the plan. \(reason)")
    }

    // MARK: - Feedback

    func rate(messageId: String, rating: String?) async {
        guard ownsChat else { return }
        try? await AgentChatAPI.feedback(token: token, teamId: teamId, sessionId: sessionId, messageId: messageId, rating: rating)
        if let i = messages.firstIndex(where: { $0.id == messageId }) { messages[i].feedback = rating }
    }

    // MARK: - Stop

    /// Asks the runtime to stop. The stream stays open: the runtime closes
    /// the turn with its own terminal frames (and persists what it did). If
    /// those never come, the turn is closed locally after the last probe.
    func stop() {
        if isNativeRuntime {
            // The button showed for a status that may be seconds old; the
            // server decides from the live one, and its refusal (a turn that
            // already ended) shows as an alert rather than a silent tap.
            guard !readOnly, !isStopping else { return }
            isStopping = true
            stopRefusal = nil
            Task {
                defer { isStopping = false }
                do {
                    if try await AgentChatAPI.cancelRuntime(token: token, teamId: teamId, sessionId: sessionId) == "runtime_unreachable" {
                        stopNotice = String(localized: "The runtime didn't respond; the turn was stopped here.")
                    }
                    // Show the stopped turn now, not at the next idle poll.
                    let observedAt = ProcessInfo.processInfo.systemUptime
                    if let detail = try? await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: sessionId, tail: 1) {
                        receiveRuntime(detail.runtimeState, observedAt: observedAt)
                    }
                } catch { stopRefusal = error.localizedDescription }
            }
            return
        }
        guard transportStreaming, !isStopping else { return }
        stoppedByUser = true
        isStopping = true
        phaseLabel = "Stopping…"
        queued = []
        guard let streamId = currentStreamId else { forceLocalStop(); return }
        endedStreamId = streamId
        Task { [weak self] in
            guard let self else { return }
            let status = await AgentChatAPI.abort(token: token, streamId: streamId)
            if status == .failed { forceLocalStop(); return }
            for delay in [1.0, 5.0, 15.0] {
                try? await Task.sleep(for: .seconds(delay))
                guard transportStreaming, currentStreamId == streamId else { return }
                let detail = try? await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: sessionId, tail: 1)
                if let detail, detail.activeRun?.streamId != streamId { forceLocalStop(); return }
            }
            if transportStreaming, currentStreamId == streamId { forceLocalStop() }
        }
    }

    /// The pre-runtime stop: close the reply here and persist it ourselves.
    private func forceLocalStop() {
        guard transportStreaming else { isStopping = false; return }
        streamTask?.cancel()
        streamTask = nil
        cancelBacklogFlush()
        liveToolOutput = LiveToolOutput()
        if let i = messages.lastIndex(where: { $0.role == .assistant }) {
            messages[i].finalizeIncompleteTools(errorText: "Stopped by user.")
            messages[i].stoppedByUser = true
            closeStreamingParts(at: i)
        }
        transportStreaming = false
        isStopping = false
        phaseLabel = nil
        currentStreamId = nil
        scheduleTranscriptSync(after: .milliseconds(250))
        Task { await reloadFromServer() }
    }

    // MARK: - Turn loop

    struct TurnOptions {
        var streamId: String
        var submission: (id: String, submission: ComposerSubmission)?
        var explicitResume = false
        var resumeFrom = 0
        var continueAfterInterruption = false
        var resumeReason: String?
        var permissionMode: String?
        var agentRuntime: String?
        var runtimeId: String?
        var initialSessionConfig: [String: String]?
    }

    private enum TurnResult {
        case completed(sawTurnComplete: Bool, paused: Paused?)
        /// The server holds the message in the session queue; the idle poll
        /// follows its turn when it starts.
        case queued
        /// The turn's stream is gone but a run is live: attach to that one.
        case follow(String)
        case failed(String)
        case aborted
    }

    private struct Paused {
        var reason: String
        var detail: JSONValue?
        var autoResumable: Bool { reason == "model-silence" || reason == "tool-execution-timeout" }
    }

    /// The chat left the screen. A stream left following a run here is not
    /// read off screen; the next open reads the conversation again and
    /// replays the run. A turn this device started keeps its stream until it ends.
    func leave() {
        guard following else { return }
        streamTask?.cancel()
        streamTask = nil
        // Not attached any more: if this view comes back, its idle poll follows the run again.
        transportStreaming = false
        currentStreamId = nil
    }

    private func startTurn(_ options: TurnOptions) {
        streamTask?.cancel()
        failedSend = nil
        following = options.explicitResume
        cancelBacklogFlush()
        transportStreaming = true
        isStopping = false
        stoppedByUser = false
        error = nil
        currentStreamId = options.streamId
        awaitingAdmission = isNativeRuntime && !options.explicitResume
        streamTask = Task { [weak self] in
            guard let self else { return }
            var options = options
            while true {
                let result = await runTurn(options)
                guard !Task.isCancelled, currentStreamId == options.streamId else { return }
                if case .completed = result { endedStreamId = options.streamId }
                switch result {
                case .aborted:
                    // A cancelled URL request without task cancellation is only a lost subscription.
                    finishTurn(error: nil)
                    return
                case .queued:
                    // No reply comes on this stream; the queued turn's own does.
                    queuedSends += 1
                    if let i = streamAssistantIndex, messages.indices.contains(i) { messages.remove(at: i) }
                    streamAssistantIndex = nil
                    // The message leaves the transcript for the queue strip until its turn runs.
                    if let pending = options.submission {
                        messages.removeAll { $0.id == pending.id }
                        showQueued(.init(id: pending.id, mine: true, text: pending.submission.text))
                    }
                    finishTurn(error: nil)
                    return
                case .failed(let message):
                    failedSend = options.submission
                    finishTurn(error: message)
                    return
                case .follow(let streamId):
                    startTurn(TurnOptions(streamId: streamId, explicitResume: true))
                    return
                case .completed(let sawTurnComplete, let paused):
                    if stoppedByUser || paused?.reason == "stopped-by-user" {
                        finishTurn(error: nil)
                        return
                    }
                    if !isNativeRuntime, !sawTurnComplete, paused == nil || paused!.autoResumable, autoResumeAttempts < 10 {
                        autoResumeAttempts += 1
                        finalizeOrphans()
                        options = TurnOptions(streamId: newId(), continueAfterInterruption: true)
                        currentStreamId = options.streamId
                        continue
                    }
                    if !sawTurnComplete, let paused {
                        finishTurn(error: describeStall(paused))
                        return
                    }
                    finishTurn(error: nil)
                    return
                }
            }
        }
    }

    private func finishTurn(error message: String?) {
        awaitingAdmission = false
        if !isNativeRuntime { finalizeOrphans() }
        if let i = messages.lastIndex(where: { $0.role == .assistant }) {
            closeStreamingParts(at: i)
            if stoppedByUser { messages[i].stoppedByUser = true }
        }
        let wasStopped = stoppedByUser
        // Over: a reopen reads this chat again, and a store may let it go.
        streamTask = nil
        transportStreaming = false
        isStopping = false
        phaseLabel = nil
        currentStreamId = nil
        if let message {
            error = message
            scheduleTranscriptSync(after: .milliseconds(250))
        } else if !isNativeRuntime, !wasStopped, let last = messages.last, last.role == .assistant, !last.hasRenderableContent {
            error = "The agent returned an empty reply."
            scheduleTranscriptSync(after: .milliseconds(250))
        }

        Task {
            if message == nil || wasStopped { await reloadFromServer() }
            await refreshResourcesAndDownloads()
            if isNativeRuntime {
                await refreshSessionConfig()
                await refreshQueue()
            }
            if !isNativeRuntime, message == nil, !wasStopped, !queued.isEmpty {
                let next = queued.removeFirst()
                await dispatch(next)
            }
        }
    }

    /// After a turn the server holds the canonical transcript (its own ids
    /// for assistant and steered messages); adopt it when it has at least
    /// what we have.
    func reloadFromServer() async {
        try? await Task.sleep(for: .milliseconds(400))
        guard !transportStreaming, !submitting else { return }
        let previousSignature = signature()
        let observedAt = ProcessInfo.processInfo.systemUptime
        guard let detail = try? await readTranscript() else { return }
        guard !transportStreaming, !submitting, signature() == previousSignature else { return }
        receiveRuntime(detail.runtimeState, observedAt: observedAt)
        adoptTranscript(from: detail)
    }

    /// Replaces the transcript with the server's, even when it holds fewer
    /// messages than this one.
    private func adoptServerTranscript() async {
        guard let detail = try? await readTranscript() else { return }
        messages = detail.messages
        baseIndex = detail.messagesFirstIndex ?? 0
    }

    private func adoptTranscript(from detail: AgentConversationDetail) {
        serverTail = ServerTail(detail)
        fromDevice = false
        setAsideUnsent(from: detail)
        let serverTotal = (detail.messagesFirstIndex ?? 0) + detail.messages.count
        let localTotal = baseIndex + messages.count
        guard serverTotal >= localTotal, !detail.messages.isEmpty else { return }

        let serverBase = detail.messagesFirstIndex ?? 0
        let adopted: [ChatMessage]
        if isNativeRuntime {
            adopted = RuntimeTranscript.reconcile(server: detail.messages, serverBase: serverBase, local: messages, localBase: baseIndex)
        } else if serverTotal == localTotal, serverBase == baseIndex,
           zip(detail.messages, messages).allSatisfy({ $0.role == $1.role }) {
            adopted = zip(detail.messages, messages).map { server, local in
                var m = local
                m.id = server.id
                m.createdAt = server.createdAt ?? local.createdAt
                m.feedback = server.feedback ?? local.feedback
                m.metadata = server.metadata
                m.reactions = server.reactions
                return m
            }
        } else {
            adopted = detail.messages
        }
        // The idle poll lands here every few seconds with what is already shown.
        // Writing it anyway redraws the whole transcript.
        if adopted != messages { messages = adopted }
        if baseIndex != serverBase { baseIndex = serverBase }
        adoptRuntime(from: detail)
        lastSyncedSignature = signature()
    }

    /// Desktop's Tab-to-accept guess; a phone offers it as a chip to tap.
    private(set) var promptSuggestion: String?

    private func adoptRuntime(from detail: AgentConversationDetail) {
        promptSuggestion = detail.promptSuggestion.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        if let t = detail.title, !t.isEmpty, t != title { title = t }
        isOwner = detail.isOwner ?? false
        manages = detail.canManage ?? isOwner
        readOnly = detail.readOnly ?? true
        if let r = detail.agentRuntime { agentRuntime = r }
        if let id = detail.runtimeId { runtimeId = id }
        if let l = detail.runtimeLabel { runtimeLabel = l }
        timelineEvents = detail.timelineEvents
        waitingAnswers = Dictionary(detail.waitingAnswers.map { ($0.requestId, $0.note) }, uniquingKeysWith: { first, _ in first })
        isArchived = detail.archivedAt != nil
        isWatching = detail.watching
    }

    /// Idle poll: the Claude Code runtime can start turns on its own
    /// (scheduled wake-ups); attach to them, or pick up what it persisted.
    func pollWhileIdle() async {
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled, loaded, loadError == nil, !messages.isEmpty, !submitting else { continue }
            let observedAt = ProcessInfo.processInfo.systemUptime
            let previousSignature = signature()
            let attached = attachedStreamId
            // Most ticks find nothing new. One message answers that; the full
            // tail (hundreds of KB, decoded on the main thread) is read only
            // when the conversation moved or a run is live.
            guard let head = try? await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: sessionId, tail: 1, displayed: false) else { continue }
            let moved = (head.activeRun.map { $0.streamId != endedStreamId } ?? false) || ServerTail(head) != serverTail
            guard let detail = moved ? try? await readTranscript() : head else { continue }
            guard !Task.isCancelled else { return }
            receiveRuntime(detail.runtimeState, observedAt: observedAt)
            adoptRuntime(from: detail)
            // A waiting message leaves the strip once its turn starts, and a usage hold once it lifts.
            // A Trigger's turn can be held before it shows here, so a moved transcript reads it too.
            if moved || !serverQueued.isEmpty || queueHold != nil { await refreshQueue() }
            if !pendingModelSettings.isEmpty { await refreshSessionConfig() }
            guard moved, !submitting, attachedStreamId == attached else { continue }
            let follow = RuntimeTranscript.runToFollow(active: detail.activeRun?.streamId, attached: attached, stopped: endedStreamId)
            let mayMove = attached == nil ? signature() == previousSignature : isNativeRuntime && !awaitingAdmission
            if let follow, mayMove {
                setAsideUnsent(from: detail)
                RuntimeTranscript.adopt(
                    snapshot: detail.messages,
                    firstIndex: detail.messagesFirstIndex,
                    messages: &messages,
                    baseIndex: &baseIndex
                )
                startTurn(TurnOptions(streamId: follow, explicitResume: true, resumeFrom: 0))
                continue
            }
            guard attached == nil, signature() == previousSignature else { continue }
            // The runtime state above and the messages it goes with land in
            // one update: a turn that starts never shows the last reply as
            // live (and unfolded) before the message that started it.
            adoptTranscript(from: detail)
            await refreshResourcesAndDownloads()
        }
    }

    private var attachedStreamId: String? { transportStreaming ? currentStreamId : nil }

    private func appendSteering(id: String, text: String, metadata: JSONValue? = nil) {
        RuntimeTranscript.steering(id: id, text: text, metadata: metadata, messages: &messages)
    }

    /// One connection attempt loop for a turn — reconnects, fresh retries
    /// and transcript rebases happen inside; returns once the turn is over.
    private func runTurn(_ options: TurnOptions) async -> TurnResult {
        var resumeFrom = options.resumeFrom
        var reconnects = 0
        var freshRetries = 0
        var idleTimeouts = 0
        var gatewayRetries = 0
        var notReadyRetries = 0
        var forceFresh = false
        var fallback = ResumeFallback()
        var accepted = false
        var sendFullTranscript = false
        var rebaseTo: Int?
        var toolExecutionMayHaveStarted = false
        var sawTurnComplete = false
        var paused: Paused?
        var lastErrorText: String?
        streamAssistantIndex = nil
        streamReducer = nil
        backlog = StreamBacklog()

        while !Task.isCancelled {
            let shouldResume = !forceFresh && ResumeFallback.resumes(explicit: options.explicitResume, reconnects: reconnects, framesReceived: resumeFrom)
            forceFresh = false

            let window = ChatMessage.transcriptWindow(messages, base: rebaseTo ?? baseIndex, full: sendFullTranscript)
            let firstPost = resumeFrom == 0 && !accepted
            // Reading a run again from its start repeats what its commands printed.
            if resumeFrom == 0, liveOutputStreamId == options.streamId { liveToolOutput = LiveToolOutput() }
            liveOutputStreamId = options.streamId
            let body = AgentChatAPI.ChatRequest(
                id: sessionId,
                teamId: teamId,
                messages: window.messages.map(\.forWire),
                baseIndex: window.baseIndex > 0 ? window.baseIndex : nil,
                streamId: options.streamId,
                resume: shouldResume,
                resumeFrom: resumeFrom,
                continueAfterInterruption: options.continueAfterInterruption && firstPost ? true : nil,
                resumeReason: firstPost ? options.resumeReason : nil,
                permissionMode: options.permissionMode,
                credentialAccess: credentialAccess?.json,
                agentRuntime: firstPost ? options.agentRuntime : nil,
                runtimeId: firstPost ? options.runtimeId : nil,
                initialSessionConfig: firstPost ? options.initialSessionConfig : nil,
                clientCapabilities: ["localTools": false, "serverQueue": true, "secretCard": true]
            )

            var needsFreshRetry = false
            var terminal = false

            do {
                defer { applyFrames(backlog.flush()) }
                try Task.checkCancellation()
                let request = try AgentChatAPI.chatRequest(token: token, body: body)
                debugLog("POST /agent/chat stream=\(options.streamId.prefix(8)) resume=\(shouldResume) from=\(resumeFrom) msgs=\(window.messages.count) base=\(window.baseIndex)")
                for try await event in SSEClient.events(for: request) {
                    if Task.isCancelled { return .aborted }
                    guard event.data != "[DONE]", let frame = JSONValue.parse(event.data),
                          let type = frame["type"]?.stringValue else { continue }
                    accepted = true
                    debugLog("frame \(type)")
                    if type.hasPrefix("tool-") || type == "authorization-decision" || type == "error" || type == "atlas-turn-paused" {
                        debugLog("  \(frame.compact.prefix(600))")
                    }

                    resumeFrom += 1
                    if type == "error" {
                        let code = frame["errorCode"]?.stringValue
                        if code == "stream_unresumable" { endedStreamId = options.streamId }
                        // The stream is gone, not failed: the server holds what the run did, so the turn ends
                        // quietly and the transcript is read, as for a run that completed.
                        if code == "stream_unresumable", sawTurnComplete || isNativeRuntime { continue }
                        lastErrorText = frame["errorText"]?.stringValue ?? "The agent hit an error."
                        // A signed-out or out-of-usage agent runtime is not transient:
                        // every fresh retry re-hits the same refusal, so fail with the
                        // guidance the backend already wrote.
                        if code == "runtime_auth_required" || code == "runtime_usage_exhausted" {
                            return .failed(lastErrorText ?? "The agent hit an error.")
                        }
                        // Another turn took the runtime after admission; the server
                        // put the message back at the head of the session queue.
                        if code == "message_queued" { return .queued }
                        needsFreshRetry = true
                        continue
                    }

                    reconnects = 0
                    idleTimeouts = 0

                    if type == "atlas-stream-done" {
                        if !needsFreshRetry { terminal = true }
                        break
                    }
                    if ["tool-input-available", "tool-output-available", "tool-output-error", "tool-approval-request"].contains(type) {
                        toolExecutionMayHaveStarted = true
                    }
                    if type == "atlas-turn-complete" { sawTurnComplete = true }
                    if type == "atlas-turn-paused" {
                        paused = Paused(reason: frame["reason"]?.stringValue ?? "other", detail: frame["detail"])
                    }
                    autoResumeAttempts = 0
                    applyFrames(backlog.receive(frame, type: type, at: Date()))
                    scheduleBacklogFlush()
                }
            } catch SSEClient.Failure.queued {
                return .queued
            } catch is CancellationError {
                return .aborted
            } catch let urlError as URLError where urlError.code == .cancelled {
                return .aborted
            } catch is ChatPayload.TooLarge {
                if !accepted && !shouldResume && reconnects == 0 { rejectUnadmittedSubmission(options.submission) }
                return .failed(ChatPayload.tooLargeMessage)
            } catch SSEClient.Failure.badStatus(let status, let bodyText) {
                if status == 413 {
                    if !accepted && !shouldResume && reconnects == 0 { rejectUnadmittedSubmission(options.submission) }
                    return .failed(ChatPayload.tooLargeMessage)
                }
                debugLog("HTTP \(status): \(bodyText ?? "")")
                if fallback.sendsFresh(status: status, body: bodyText, resumed: shouldResume, framesReceived: resumeFrom, explicit: options.explicitResume, nativeRuntime: isNativeRuntime) {
                    // The stream is gone, not the turn: the run may have ended or
                    // moved on. Asking again would make the agent answer twice.
                    if case .streamNotResumable = AgentChatAPI.conflict(status: status, body: bodyText) {
                        guard let detail = try? await readTranscript() else {
                            return .failed(AgentChatAPI.Conflict.streamNotResumable.localizedDescription)
                        }
                        let sent = messages.last { $0.role == .user }?.id
                        let next = ResumeFallback.afterStreamGone(stored: detail.messages, activeRun: detail.activeRun?.streamId, sent: sent)
                        if next != .resend {
                            RuntimeTranscript.adopt(snapshot: detail.messages, firstIndex: detail.messagesFirstIndex, messages: &messages, baseIndex: &baseIndex)
                        }
                        switch next {
                        case .follow(let streamId): return .follow(streamId)
                        case .replied: return .completed(sawTurnComplete: true, paused: nil)
                        case .resend: break
                        }
                    }
                    forceFresh = true
                    continue
                }
                let conflict = AgentChatAPI.conflict(status: status, body: bodyText)
                switch conflict {
                case .transcriptOutOfSync(let stored) where !sendFullTranscript:
                    if let stored, rebaseTo == nil { rebaseTo = stored } else { sendFullTranscript = true }
                    continue
                // A send the server queue does not take (a new conversation, a
                // continuation) can still meet a runtime that is starting up.
                case .runtimeNotReady where !accepted && notReadyRetries < 30:
                    notReadyRetries += 1
                    phaseLabel = "Waiting for the runtime to be ready…"
                    try? await Task.sleep(for: backoff(notReadyRetries, base: 0.5, max: 3))
                    continue
                case .other(_, _, let code) where reconnects == 0 && [502, 503, 504, 520, 521, 522, 523, 524].contains(code) && gatewayRetries < 3:
                    gatewayRetries += 1
                    try? await Task.sleep(for: backoff(gatewayRetries, base: 0.7, max: 5))
                    if !isNativeRuntime && !options.explicitResume { forceFresh = true; resumeFrom = 0 } else { reconnects += 1 }
                    continue
                // The runtime refused the start and the server put the message back
                // in its queue: it was not refused, so it is not a failed send.
                case .other(let code, _, _) where code == "message_queued":
                    return .queued
                case .other(let code, _, _) where code == "invalid_message_batch" && !accepted:
                    // Messages here the server never stored: take the server's transcript.
                    rejectUnadmittedSubmission(options.submission)
                    await adoptServerTranscript()
                    return .failed("This task changed elsewhere and was reloaded. Retry to send your message.")
                // As with an expired stream frame: the run is gone, not failed, so the turn ends quietly.
                case .streamNotResumable where isNativeRuntime:
                    endedStreamId = options.streamId
                    return .completed(sawTurnComplete: true, paused: nil)
                default:
                    if case .streamNotResumable = conflict { endedStreamId = options.streamId }
                    // Only a send the server refused, never one it queued or already runs.
                    if !accepted && !shouldResume && reconnects == 0 { rejectUnadmittedSubmission(options.submission) }
                    return .failed(conflict.localizedDescription)
                }
            } catch SSEClient.Failure.frameTimeout {
                return .failed(SSEClient.Failure.frameTimeout.localizedDescription)
            } catch SSEClient.Failure.idleTimeout {
                debugLog("idle timeout")
                idleTimeouts += 1
                if idleTimeouts > 3 { return .failed("The connection kept going quiet; please try again.") }
                reconnects += 1
                continue
            } catch {
                if Task.isCancelled { return .aborted }
                debugLog("stream error: \(error)")
                reconnects += 1
                phaseLabel = "Reconnecting…"
                if reconnects > 20 { return .failed(error.localizedDescription) }
                try? await Task.sleep(for: backoff(reconnects, base: 0.5, max: 5))
                continue
            }

            if Task.isCancelled { return .aborted }

            if needsFreshRetry {
                if isNativeRuntime || options.explicitResume || toolExecutionMayHaveStarted {
                    return .failed(lastErrorText ?? "The agent hit an error.")
                }
                freshRetries += 1
                if freshRetries > 3 { return .failed(lastErrorText ?? "The agent hit an error.") }
                // Drop the partial reply and start the turn over.
                if let i = streamAssistantIndex, messages.indices.contains(i) { messages.remove(at: i) }
                streamAssistantIndex = nil
                streamReducer = nil
                forceFresh = true
                resumeFrom = 0
                try? await Task.sleep(for: backoff(freshRetries, base: 0.6, max: 4))
                continue
            }

            if terminal || sawTurnComplete {
                return .completed(sawTurnComplete: sawTurnComplete, paused: paused)
            }

            // Closed without a terminal frame: reconnect and resume.
            debugLog("stream closed without terminal frame (frames so far: \(resumeFrom))")
            reconnects += 1
            phaseLabel = "Reconnecting…"
            if reconnects > 20 { return .failed("Lost the connection to Nuphos.") }
            try? await Task.sleep(for: backoff(reconnects, base: 0.5, max: 5))
        }
        return .aborted
    }

    /// Routes one frame: SDK frames into the streamReducer, Atlas frames into
    /// session state.
    private func handle(frame: JSONValue, type: String) {
        switch type {
        case "runtime-state":
            awaitingAdmission = false
            let age = max(0, Date.now.timeIntervalSince1970 - (frame["emittedAt"]?.numberValue ?? 0) / 1000)
            receiveRuntime(frame["snapshot"], observedAt: ProcessInfo.processInfo.systemUptime - age)
            return
        case "data-steering":
            if let id = frame["data"]?["id"]?.stringValue, let text = frame["data"]?["text"]?.stringValue {
                appendSteering(id: id, text: text, metadata: frame["data"]?["metadata"])
                if let i = streamAssistantIndex, messages.indices.contains(i) { streamReducer?.message.parts = messages[i].parts }
            }
            return
        case "tool-output-delta":
            liveToolOutput.receive(frame)
            return
        case "tool-output-available", "tool-output-error":
            if let id = frame["toolCallId"]?.stringValue { liveToolOutput.finish(id) }
        case "phase":
            if !isStopping { phaseLabel = Self.phaseLabel(frame["phase"]?.stringValue) }
            return
        case "atlas-turn-complete", "atlas-turn-paused":
            awaitingAdmission = false
            if let turn = frame["turnKey"]?.stringValue ?? currentStreamId {
                ConversationUnread.forAccount(token).observe(team: teamId, session: sessionId, turn: turn)
            }
            phaseLabel = nil
            return
        case "atlas-transcript-tail":
            // The server's authoritative copy of this turn, starting at
            // conversation index `messagesFirstIndex`. Earlier history stays.
            guard let raw = frame["messages"]?.arrayValue,
                  let first = frame["messagesFirstIndex"]?.numberValue else { return }
            let decoded = raw.enumerated().map { index, value in
                (try? JSONEncoder().encode(value)).flatMap { try? Self.snapshotDecoder.decode(ChatMessage.self, from: $0) }
                    ?? .unreadable(at: Int(first) + index)
            }
            // A tail that does not meet the loaded history waits for the next refresh.
            let kept = Int(first) - baseIndex
            guard !decoded.isEmpty, kept >= 0, kept <= messages.count else { return }
            messages = Array(messages.prefix(kept)) + decoded
            streamAssistantIndex = messages.lastIndex { $0.role == .assistant }
            streamReducer = streamAssistantIndex.map { UIStreamReducer(message: messages[$0]) }
            lastSyncedSignature = signature()
            transcriptOwnedByServer = true
            return
        case "turn-interrupted":
            guard let part = ChatPart.TurnInterruptedPart(json: frame) else { return }
            if streamAssistantIndex == nil {
                let m = ChatMessage(role: .assistant, parts: [])
                messages.append(m)
                streamAssistantIndex = messages.count - 1
                streamReducer = UIStreamReducer(message: m)
            }
            guard let i = streamAssistantIndex else { return }
            messages[i].parts.removeAll { if case .turnInterrupted(let p) = $0 { return p.id == part.id }; return false }
            messages[i].parts.append(.turnInterrupted(part))
            streamReducer?.message.parts = messages[i].parts
            return
        case "atlas-turn-start":
            guard let raw = frame["messages"]?.arrayValue else { return }
            let input = raw.compactMap { value -> ChatMessage? in
                guard let data = try? JSONEncoder().encode(value) else { return nil }
                return try? Self.snapshotDecoder.decode(ChatMessage.self, from: data)
            }
            RuntimeTranscript.userTurn(input, messages: &messages)
            streamAssistantIndex = nil
            streamReducer = nil
            return
        case "atlas-autonomous-turn-start":
            let messageId = frame["messageId"]?.stringValue ?? "autonomous:\(currentStreamId ?? sessionId)"
            let i = RuntimeTranscript.autonomous(messageId, messages: &messages)
            streamAssistantIndex = i
            streamReducer = UIStreamReducer(message: messages[i])
            return
        case "authorization-decision":
            guard let callId = frame["toolCallId"]?.stringValue, let (mi, pi, part) = findTool(callId) else { return }
            var t = part
            t.authorization = frame
            messages[mi].parts[pi] = .tool(t)
            return
        case "memory-ingest":
            applyMemoryIngest(frame, assistantIndex: streamAssistantIndex)
            return
        case "memory-provenance":
            applyMemoryProvenance(frame)
            return
        default:
            break
        }

        // A replay start targets its original message, never another bubble.
        if type == "start", let id = frame["messageId"]?.stringValue,
           let i = messages.firstIndex(where: { $0.id == id }) {
            messages[i].parts = []
            streamAssistantIndex = i
            streamReducer = UIStreamReducer(message: messages[i])
        }
        // SDK frame → the assistant message being built.
        if streamAssistantIndex == nil {
            let m = ChatMessage(role: .assistant, parts: [])
            messages.append(m)
            streamAssistantIndex = messages.count - 1
            streamReducer = UIStreamReducer(message: m)
        }
        guard let i = streamAssistantIndex, messages.indices.contains(i) else { return }
        if streamReducer == nil { streamReducer = UIStreamReducer(message: messages[i]) }

        if !isStopping {
            if type == "start" { phaseLabel = phaseLabel ?? "Thinking…" }
            if type == "text-delta" || type == "reasoning-delta" || type == "tool-input-start" { phaseLabel = nil }
            if type == "tool-output-available" || type == "tool-output-denied" {
                // After an approval the backend runs the command first.
                phaseLabel = nil
            }
        }

        streamReducer?.message.parts = messages[i].parts
        let outcome = streamReducer!.apply(frame)
        var updated = streamReducer!.message
        updated.createdAt = messages[i].createdAt ?? .now
        updated.turnOrigin = messages[i].turnOrigin
        messages[i] = updated
        if case .error(let text) = outcome { error = text }
        // The server persists the turn itself; no PUT while streaming.
    }

    /// "Memory recalled": kept at the top of the reply; a later frame with
    /// the same turn key (the post-turn replacement) supersedes the first.
    private func applyMemoryProvenance(_ frame: JSONValue) {
        let recalled = (frame["recalledPersonalIds"]?.arrayValue?.count ?? 0) + (frame["recalledTeamIds"]?.arrayValue?.count ?? 0)
        let fetched = frame["fetchedIds"]?.arrayValue?.count ?? 0
        if streamAssistantIndex == nil {
            let m = ChatMessage(role: .assistant, parts: [])
            messages.append(m)
            streamAssistantIndex = messages.count - 1
            streamReducer = UIStreamReducer(message: m)
        }
        guard let i = streamAssistantIndex else { return }
        let key = "\(frame["sessionId"]?.stringValue ?? "")/\(frame["turnKey"]?.stringValue ?? "")"
        var parts = messages[i].parts.filter { part in
            if case .other(let v) = part, v["type"]?.stringValue == "memory-provenance" {
                let k = "\(v["sessionId"]?.stringValue ?? "")/\(v["turnKey"]?.stringValue ?? "")"
                return k != key
            }
            return true
        }
        if recalled + fetched > 0 { parts.insert(.other(frame), at: 0) }
        messages[i].parts = parts
        streamReducer?.message.parts = parts
    }

    private func applyMemoryIngest(_ frame: JSONValue, assistantIndex: Int?) {
        guard let i = assistantIndex ?? messages.lastIndex(where: { $0.role == .assistant }) else { return }
        let eventId = frame["eventId"]?.stringValue ?? UUID().uuidString
        let created = frame["memoriesCreated"]?.numberValue ?? 0
        let updatedCount = frame["memoriesUpdated"]?.numberValue ?? 0
        let ok = frame["status"]?.stringValue == "ok" && frame["jobStatus"]?.stringValue == "succeeded" && created + updatedCount > 0
        messages[i].parts.removeAll { part in
            if case .other(let v) = part, v["type"]?.stringValue == "memory-ingest", v["eventId"]?.stringValue == eventId { return true }
            return false
        }
        if ok { messages[i].parts.append(.other(frame)) }
    }

    // MARK: - Transcript sync

    private func signature() -> Int {
        var hasher = Hasher()
        hasher.combine(sessionId)
        hasher.combine(title)
        hasher.combine(baseIndex)
        for m in messages {
            hasher.combine(m.id)
            hasher.combine(m.role)
            hasher.combine(m.wireParts.map { $0.json.compact })
        }
        return hasher.finalize()
    }

    private func scheduleTranscriptSync(after delay: Duration) {
        transcriptSyncTask?.cancel()
        transcriptSyncTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            await syncTranscriptNow()
        }
    }

    func syncTranscriptNow() async {
        guard ownsChat, !messages.isEmpty, !transcriptOwnedByServer else { return }
        // The server keeps its first `baseIndex` messages and makes the rest what's
        // sent, so writing this list back would delete a message this app can't read.
        guard !messages.contains(where: \.isIncomplete) else { return }
        let sig = signature()
        guard sig != lastSyncedSignature else { return }
        let wire = messages.map(\.forWire)
        // The first PUT of a new conversation binds it to its runtime.
        let binding = messages.count == 1 && baseIndex == 0 ? runtime : nil
        do {
            let stored = try await AgentChatAPI.putTranscript(
                token: token, teamId: teamId, sessionId: sessionId, title: title,
                messages: wire, baseIndex: transcriptFullResend ? nil : (transcriptRebasedTo ?? baseIndex),
                agentRuntime: binding?.provider.rawValue, runtimeId: binding?.id
            )
            synced(stored: stored, signature: sig)
        } catch AgentChatAPI.Conflict.transcriptOutOfSync(let stored) {
            if let stored, transcriptRebasedTo == nil, !transcriptFullResend {
                transcriptRebasedTo = stored
            } else {
                transcriptFullResend = true
            }
            // One retry with the adjusted base; give up quietly otherwise.
            if let stored = try? await AgentChatAPI.putTranscript(
                token: token, teamId: teamId, sessionId: sessionId, title: title,
                messages: wire, baseIndex: transcriptFullResend ? nil : transcriptRebasedTo
            ) {
                synced(stored: stored, signature: sig)
            }
        } catch {
            // Best effort; the backend syncs its own copy at turn end.
            debugLog("transcript sync failed: \(error)")
        }
    }

    /// A skipped transcript means the server keeps its own: stop writing over it.
    private func synced(stored: Bool, signature: Int) {
        if stored { lastSyncedSignature = signature } else { transcriptOwnedByServer = true }
    }

    // MARK: - Helpers

    private func findTool(_ callId: String) -> (Int, Int, ChatPart.ToolPart)? {
        for mi in messages.indices.reversed() {
            for pi in messages[mi].parts.indices {
                if case .tool(let t) = messages[mi].parts[pi], t.toolCallId == callId { return (mi, pi, t) }
            }
        }
        return nil
    }

    private func finalizeOrphans() {
        if let i = messages.lastIndex(where: { $0.role == .assistant }) {
            messages[i].finalizeIncompleteTools()
        }
    }

    private func closeStreamingParts(at i: Int) {
        var r = UIStreamReducer(message: messages[i])
        r.finishStreamingParts()
        messages[i] = r.message
    }

    private func newId() -> String { UUID().uuidString.lowercased() }

    private static let logger = Logger(subsystem: "ai.nuphos.ios", category: "chat")

    private func debugLog(_ message: @autoclosure () -> String) {
        #if DEBUG
        let text = message()
        Self.logger.info("\(text, privacy: .public)")
        #endif
    }

    private func backoff(_ attempt: Int, base: Double, max cap: Double) -> Duration {
        .seconds(min(cap, base * pow(2, Double(max(0, attempt - 1)))))
    }

    private func describeStall(_ paused: Paused) -> String {
        switch paused.reason {
        case "model-silence": "The model stopped responding. Send a message to continue."
        case "tool-execution-timeout": "A tool ran for too long and was stopped."
        case "output-budget": "The reply hit its length limit."
        case "turn-deadline": "The reply hit its time limit."
        case "content-filter": "The reply was blocked by a content filter."
        case "shutdown": "The server restarted mid-reply. Send a message to continue."
        case "producer-stalled": "The runtime went quiet and the reply was closed. Send a message to continue."
        case "stream-ended-without-result": "The reply ended before the agent finished. Send a message to continue."
        default: "The reply was interrupted."
        }
    }

    static func phaseLabel(_ phase: String?) -> String? {
        switch phase {
        case "request-accepted": "Starting…"
        case "saving-turn": "Saving…"
        case "building-context": "Building context…"
        case "loading-credentials": "Loading credentials…"
        case "preparing-tools": "Preparing tools…"
        case "building-prompt": "Building prompt…"
        case "recalling-memory": "Recalling memory…"
        case "preparing-model": "Preparing model…"
        case "connecting-model": "Connecting…"
        case "thinking": "Thinking…"
        case "stopping": "Stopping…"
        default: nil
        }
    }

    private static let snapshotDecoder: JSONDecoder = {
        let d = JSONDecoder()
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        d.dateDecodingStrategy = .custom { decoder in
            let raw = try decoder.singleValueContainer().decode(String.self)
            if let date = iso.date(from: raw) ?? plain.date(from: raw) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Bad date: \(raw)"))
        }
        return d
    }()
}

/// A conversation's last message and its index: equal means nothing was
/// appended or rewritten at the end since the last read. A reaction on an
/// earlier message changes only when the transcript was last updated.
private struct ServerTail: Equatable {
    let index: Int
    let message: ChatMessage
    let updatedAt: String?

    init?(_ detail: AgentConversationDetail) {
        guard let last = detail.messages.last else { return nil }
        index = (detail.messagesFirstIndex ?? 0) + detail.messages.count - 1
        message = last
        updatedAt = detail.transcriptUpdatedAt
    }
}

/// The message a chat, Bot or Task opens at, by conversation: set just before a wake-up's line or an
/// Inbox mention opens it. Observed, so one that is already open goes there too.
@MainActor
@Observable
final class ChannelPostJump {
    static let shared = ChannelPostJump()
    var pending: [String: String] = [:]
    /// Chats opened at an older message whose reader has not been down to the newest one yet.
    private var behind: Set<String> = []

    /// What is below the message a chat was opened at has not been on screen, so it stays unread.
    func isBehind(_ chat: String) -> Bool { pending[chat] != nil || behind.contains(chat) }

    /// The chat goes to its message now.
    func arrive(in chat: String) {
        pending[chat] = nil
        behind.insert(chat)
    }

    /// At its message, or on the way back down from it.
    func hasArrived(in chat: String) -> Bool { pending[chat] == nil && behind.contains(chat) }

    func reachEnd(of chat: String) { behind.remove(chat) }

    /// The conversation was left: opened again without a message to go to, it opens as usual.
    func leave(_ conversation: String) {
        pending[conversation] = nil
        behind.remove(conversation)
    }
}
