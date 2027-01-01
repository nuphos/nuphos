import SwiftUI

/// The chat screen: transcript rows, activity, approvals, and the composer.
struct ConversationView: View {
    @AppStorage(BotAvatars.enabledKey, store: BotAvatars.defaults) private var botAvatars = true
    @Bindable var session: ChatSession
    /// First message for a brand-new chat, sent once the view appears.
    var initialPrompt: ComposerSubmission?
    var onArchived: (() -> Void)?
    /// Top-level page that presented this chat, used by navigation diagnostics.
    var sourcePage = HomePage.agent.rawValue

    @State private var draft = ""
    @State private var reactingTo: ReactionTarget?
    @State private var toolDetail: ChatPart.ToolPart?
    /// This Task's open questions, and the one whose sheet is open.
    @State private var questions: OpenQuestions?
    @State private var round: InboxRound?
    @State private var openCard: ToolCard?
    /// A plan link tapped in the transcript.
    @State private var planLink: PlanLink.Target?
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @State private var didSendInitial = false
    @Environment(AgentStore.self) private var store
    @State private var archiveError: String?
    @State private var confirmBotArchive = false
    @State private var updating = false
    @State private var showRename = false
    @State private var renamedTitle = ""
    @State private var showRuntimes = false
    @State private var showShare = false
    /// The desktop or terminal open from this conversation: beside it where the window is wide, else full screen.
    @State private var pane: (any BesidePane)?
    /// The dock panel: this conversation's dock, mirrored from the Mac.
    @State private var dockOpen = false
    @State private var summaryOpen = false
    @State private var summaryTarget: AgentConversation?
    /// A dock page open in the phone's own browser.
    @State private var web: DockWeb?
    /// An iPhone screen opened from the dock: Runtimes or Connectors.
    @State private var dockScreen: DockDestination?
    /// A watched tab is laid out on the Mac at this screen's size, so its page fits the phone.
    private static var screenSize: CGSize {
        #if NUPHOS_SHARE_EXTENSION
        // Extensions cannot reach UIApplication; the share sheet keeps the default size.
        return CGSize(width: 390, height: 844)
        #else
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return scene?.screen.bounds.size ?? CGSize(width: 390, height: 844)
        #endif
    }
    /// The dock shows the owner's own computer, so only the owner gets it.
    private var hasDock: Bool { !session.isNew && session.ownsChat }
    @State private var referencedAgents = ReferencedAgents()
    @State private var jump: TranscriptJump?
    @State private var readingBack = false

    private var taskOptions: some View {
        Menu {
            if hasDock {
                Button { dismissComposerKeyboard(); dockOpen = true } label: {
                    Label("Work tools", image: "lucide-monitor")
                }
            }
            if session.loaded && session.shareable {
                Button { showShare = true } label: { Label("Add people", image: "lucide-user-plus") }
            }
            // Desktop's Copy menu: every chat has a link and an ID, shareable or not.
            if !session.isNew, let link = SessionLink.url(teamId: session.teamId, sessionId: session.sessionId) {
                Button { UIPasteboard.general.string = link.absoluteString } label: { Label("Copy link", image: "lucide-link") }
                Button { UIPasteboard.general.string = session.sessionId } label: {
                    Label(session.isBot ? "Copy Bot ID" : "Copy task ID", image: "lucide-copy")
                }
            }
            if let watching = session.isWatching {
                Button {
                    Task {
                        updating = true
                        defer { updating = false }
                        do { try await session.setWatching(!watching) }
                        catch { archiveError = error.localizedDescription }
                    }
                } label: {
                    Label(watching ? String(localized: "Unwatch") : String(localized: "Watch"), image: watching ? "lucide-bell-off" : "lucide-bell")
                }
            }
            if session.ownsChat {
                Button { renamedTitle = session.title; showRename = true } label: { Label("Rename", image: "lucide-pencil") }
            }
            if session.canManage {
                Button { showRuntimes = true } label: { Label("Switch runtime", image: "lucide-arrow-left-right") }
                    .disabled(session.isStreaming)
                Button {
                    // An archived chat leaves the list, so go
                    // back to it at once and archive from there,
                    // as a swipe does; a restored one rejoins it.
                    if !session.isArchived {
                        if session.isBot { confirmBotArchive = true } else { archiveTask() }
                        return
                    }
                    Task {
                        updating = true
                        defer { updating = false }
                        do {
                            try await session.setArchived(false)
                            await store.reload()
                        } catch { archiveError = error.localizedDescription }
                    }
                } label: {
                    Label(session.isArchived ? String(localized: "Restore from archive") : String(localized: "Archive"), image: session.isArchived ? "lucide-archive-restore" : "lucide-archive")
                }
            }
        } label: {
            // A Label, not a bare Image: the bar takes it as a
            // native item, so the whole glass answers, not just
            // the glyph.
            Label("Task options", image: "lucide-ellipsis")
        }
        .disabled(updating)
        .accessibilityLabel("Task options")
    }

    private func moveRuntime(_ runtime: RuntimeInstance) {
        Task {
            updating = true
            defer { updating = false }
            do { try await session.move(to: runtime); await store.reload() }
            catch { archiveError = error.localizedDescription }
        }
    }

    private func archiveTask() {
        summaryOpen = false
        if let onArchived { onArchived() } else { dismiss() }
        Task { await store.archive(sessionId: session.sessionId, teamId: session.teamId) }
    }

    private func toggleSummary() {
        if summaryOpen { summaryOpen = false; return }
        // Opens at once: the sheet paints its own loading state while the summary is read.
        dismissComposerKeyboard()
        summaryOpen = true
    }

    private func dismissComposerKeyboard() {
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
    }

    private var rows: [ChatRow] {
        let devices = store.agentDevicesLoaded || store.agentDevicesError ? store.agentDevices : nil
        return ChatRow.rows(for: session, presence: .of(conversationRuntime?.local, devices: devices))
            + ChatRow.questions(questions?.list ?? [], messages: session.messages)
    }

    private func readQuestions() async {
        let id = session.sessionId
        await questions?.refresh { BotQuestions.open(rows: $0.filter { $0.sessionId == id }) }
    }

    /// Read again when a turn starts or ends, and while the chat is open, as the summary panel does.
    private func watchQuestions() async {
        guard !session.isNew else { return }
        if questions == nil { questions = OpenQuestions(token: store.token, teamId: session.teamId) }
        while !Task.isCancelled {
            await readQuestions()
            do { try await Task.sleep(for: .seconds(20)) } catch { return }
        }
    }

    /// Shown instead of the transcript while it loads or after it failed.
    @ViewBuilder
    private var placeholder: some View {
        if !session.loaded || session.awaitingReplay {
            ProgressView().tint(Theme.muted)
        } else if let loadError = session.loadError {
            // Not ContentUnavailableView: with an asset image it draws the glyph tiny and leaves a
            // wide gap above the title. The icon, title and reason sit together, centred.
            VStack(spacing: 8) {
                LucideIcon("message-circle-warning", size: 36).foregroundStyle(Theme.muted)
                    .padding(.bottom, 4)
                Text("Couldn't load this task").font(.title3.weight(.semibold)).foregroundStyle(Theme.heading)
                Text(loadError).font(.subheadline).foregroundStyle(Theme.muted)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 32)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// Opened from an Inbox mention: the message to go to, until it is in view or known to be gone.
    private var wanted: String? { ChannelPostJump.shared.pending[session.sessionId] }

    /// Changes whenever the message to go to may have come within reach.
    private var reach: [String?] {
        guard let wanted else { return [] }
        return [wanted, showsTranscript && !session.loading ? "read" : nil,
                session.streaming || session.transportStreaming ? "running" : nil, session.has(wanted) ? "here" : nil]
    }

    /// Goes to the message once the conversation has been read, reading further back for an older
    /// one between turns. A message that is gone leaves the conversation at its end.
    private func showWanted() {
        guard let wanted, showsTranscript, !session.loading else { return }
        if goTo(wanted) { return }
        guard !readingBack, !session.streaming, !session.transportStreaming else { return }
        readingBack = true
        Task {
            await session.loadBack(to: wanted)
            readingBack = false
            // A turn that started meanwhile is waited for.
            guard self.wanted == wanted, session.has(wanted) || !(session.streaming || session.transportStreaming) else { return }
            if !goTo(wanted) { ChannelPostJump.shared.pending[session.sessionId] = nil }
        }
    }

    private func goTo(_ messageId: String) -> Bool {
        guard session.has(messageId), let row = ChatRow.rowID(for: messageId, in: rows) else { return false }
        ChannelPostJump.shared.pending[session.sessionId] = nil
        jump = TranscriptJump(rowID: row, animated: false)
        return true
    }

    private var showsTranscript: Bool { session.loaded && !session.awaitingReplay && session.loadError == nil }

    var body: some View {
        Group {
            #if os(iOS)
            // The transcript's controller also docks the composer, so it is
            // there while the chat loads too.
            transcript
            #else
            if showsTranscript { transcript } else { placeholder }
            #endif
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The summary answers questions too, so closing it reads the chat's again.
        .sheet(isPresented: $summaryOpen, onDismiss: { Task { await readQuestions() } }) {
            AgentSummaryPanel(session: session, close: { summaryOpen = false }, archive: archiveTask, editTrigger: { message in
                draft = message
                summaryOpen = false
            }) { row in
                summaryOpen = false
                summaryTarget = row
            }
            .environment(store)
            .presentationDetents([.large])
        }
        .sheet(isPresented: Binding(get: { dockOpen }, set: { dockOpen = $0 && hasDock })) {
            DockPanel(session: session) {
                dockOpen = false
                pane = session.makeDesktop()
            } openTerminal: {
                dockOpen = false
                pane = session.makeTerminal()
            } openWeb: { url, tab in
                dockOpen = false
                web = DockWeb(url: url, tabId: tab)
            } openScreen: { screen in
                dockScreen = screen
            } close: {
                dockOpen = false
            }
        }
        .fullScreenCover(item: $web) { page in
            NativeBrowser(session: session, url: page.url, tabId: page.tabId) { tab in
                web = nil
                // The Mac's own page, live: only when asked for, from the browser's menu.
                pane = session.makeLiveView(tab: tab, size: Self.screenSize)
            } close: {
                web = nil
            }
        }
        .sheet(item: $dockScreen) { screen in
            NavigationStack { DockScreen(destination: screen) }
        }
        .navigationDestination(item: $summaryTarget) { row in
            ConversationView(session: store.session(for: row))
        }
        #if DEBUG
        .onChange(of: session.loaded, initial: true) { _, loaded in
            if loaded && CommandLine.arguments.contains("-show-agent-summary") {
                dismissComposerKeyboard()
                summaryOpen = true
            }
        }
        #endif
        .pane($pane)
        .background(Theme.chatCanvas)
        #if !os(iOS)
        .safeAreaInset(edge: .bottom, spacing: 0) { composer }
        #endif
        .onAppear {
            UIEventLog.pageTransition(from: sourcePage, to: "chat")
            Analytics.shared.screen("chat", teamID: session.teamId)
            if draft.isEmpty { draft = ComposerDrafts.text(team: session.teamId, session: session.sessionId, identity: store.token) }
        }
        .onChange(of: draft) { _, text in
            ComposerDrafts.set(text, team: session.teamId, session: session.sessionId, identity: store.token)
        }
        .onDisappear {
            UIEventLog.pageTransition(from: "chat", to: sourcePage)
            // Read aloud plays only while its conversation is on screen.
            ReadAloud.shared.stop(inSession: session.sessionId)
        }
        .alert("Rename task", isPresented: $showRename) {
            TextField("Title", text: $renamedTitle)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                Task {
                    do { try await session.rename(renamedTitle.trimmingCharacters(in: .whitespacesAndNewlines)); await store.reload() }
                    catch { archiveError = error.localizedDescription }
                }
            }.disabled(renamedTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || renamedTitle.count > 120)
        }
        .navigationTitle(session.title)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .keepsNavigationBar()
        #endif
        .toolbar {
            ToolbarItem(placement: .principal) { titleBar }
            if !session.isNew {
                ToolbarItem(placement: .topBarTrailing) {
                    taskOptions
                }
            }
        }
        .alert("This is a Bot. Archive the Bot?", isPresented: $confirmBotArchive) {
            Button("Cancel", role: .cancel) {}
            Button("Archive Bot", role: .destructive, action: archiveTask)
        } message: {
            Text("Its chat is archived with it. Unarchive either one to bring both back.")
        }
        .alert("Couldn't update task", isPresented: Binding(get: { archiveError != nil }, set: { if !$0 { archiveError = nil } })) {
            Button("OK") { archiveError = nil }
        } message: {
            Text(archiveError ?? "")
        }
        // Wherever the reader is in the transcript, a refused Stop is answered.
        .alert("Could not stop the turn on the server", isPresented: Binding(get: { session.stopRefusal != nil }, set: { if !$0 { session.stopRefusal = nil } })) {
            Button("OK") { session.stopRefusal = nil }
        } message: {
            Text(session.stopRefusal ?? "")
        }
        .alert(session.stopNotice ?? "", isPresented: Binding(get: { session.stopNotice != nil }, set: { if !$0 { session.stopNotice = nil } })) {
            Button("OK") { session.stopNotice = nil }
        }
        .sheet(item: $toolDetail) { ToolDetailSheet(part: $0, session: session) }
        .task(id: "\(session.sessionId) \(session.isNew) \(session.isStreaming)") { await watchQuestions() }
        .sheet(item: $round) { round in
            if let questions {
                InboxRoundSheet(inbox: questions, round: round, inInbox: false, botId: session.sessionId) { url in
                    self.round = nil
                    open(link: url)
                }
            }
        }
        .sheet(item: $reactingTo) { target in
            ReactionPicker { emoji in
                let server = session.messages.last { $0.id == target.id }?.reactions ?? []
                Task { await session.reactions.pick(emoji, on: target.id, server: server) }
            }
        }
        .overlay(alignment: .top) {
            if ReadAloud.shared.state != .idle, ReadAloud.shared.sessionId == session.sessionId {
                ReadAloudBar(reader: ReadAloud.shared)
            } else if let notice = ReadAloud.shared.notice(in: session.sessionId) {
                Text(notice)
                    .font(.subheadline)
                    .foregroundStyle(Theme.heading)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .glass(in: Capsule())
                    .padding(.horizontal, 16).padding(.top, 8)
                    .accessibilityIdentifier("read-aloud.notice")
                    .task(id: notice) { try? await Task.sleep(for: .seconds(6)); ReadAloud.shared.clearNotice(notice, in: session.sessionId) }
            }
        }
        .overlay(alignment: .top) {
            if let failure = session.reactions.failure {
                Text(failure)
                    .font(.subheadline)
                    .foregroundStyle(Theme.heading)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .glass(in: Capsule())
                    .padding(.horizontal, 16).padding(.top, 8)
                    .accessibilityIdentifier("reaction.failure")
                    .task { try? await Task.sleep(for: .seconds(5)); session.reactions.failure = nil }
            }
        }
        .fullScreenCover(item: $openCard) { ToolCardPanel(card: $0) }
        .sheet(isPresented: $showShare) {
            if session.shareable { ShareSessionSheet(session: session).presentationDetents([.medium, .large]) }
        }
        .sheet(isPresented: $showRuntimes) {
            RuntimePickerSheet(session: session, onMove: moveRuntime)
        }
        .sheet(item: $planLink) { target in
            PlanLinkSheet(target: target, approve: { plan in try await session.approvePlan(plan.id) }) { planLink = nil }
        }
        // A computer comes and goes while the conversation stays open: keep its presence current.
        .task(id: conversationRuntime?.local?.deviceId) {
            guard conversationRuntime?.local != nil else { return }
            while !Task.isCancelled {
                // Only an offline Box can be paused; a computer known not to be a Box is not asked again.
                if let local = conversationRuntime?.local, local.online == false,
                   !store.agentDevices.contains(where: { $0.deviceId == local.deviceId && $0.box == nil }) {
                    await store.loadAgentDevices(metrics: false)
                }
                try? await Task.sleep(for: .seconds(15))
                await store.loadRuntimes()
            }
        }
        // Whether the viewer manages a signed-out agent's computer reads the devices, which a chat may not have read yet.
        .task(id: RuntimeInstance.devicesToRead(session.runtimeId ?? session.runtime?.id, runtimes: store.runtimes, error: session.error)) {
            guard RuntimeInstance.devicesToRead(session.runtimeId ?? session.runtime?.id, runtimes: store.runtimes, error: session.error) != nil else { return }
            await store.loadAgentDevices(metrics: false)
        }
        .task {
            if session.isNew, let initialPrompt, !didSendInitial {
                didSendInitial = true
                session.send(initialPrompt)
            }
            #if DEBUG
            // `-approve-plan <id>`: exercise the approval round-trip.
            let args = CommandLine.arguments
            if let i = args.firstIndex(of: "-approve-plan"), i + 1 < args.count, !session.isNew {
                _ = try? await session.approvePlan(args[i + 1])
            }
            #endif
        }
        .onChange(of: reach, initial: true) { showWanted() }
        // A queued send may wait on its computer: read the runtimes again so its state shows.
        .task(id: session.queuedSends) {
            await store.loadRuntimes()
        }
    }

    /// Whether the task summary can open: the same condition the summary button had.
    private var summaryAvailable: Bool { session.loaded && (initialPrompt == nil || !session.isNew) }

    /// The conversation's avatar and title. It opens the task summary, with a faint chevron
    /// saying so, as a contact's name does in Messages; without a summary it is plain.
    @ViewBuilder private var titleBar: some View {
        let content = HStack(spacing: 8) {
            AgentAvatar(agentId: session.sessionId, runtime: session.agentRuntime)
            Text(session.title)
                .font(Theme.Text.label.weight(.semibold))
                .foregroundStyle(Theme.heading)
                .lineLimit(1)
                .layoutPriority(0)
            if summaryAvailable {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Theme.muted.opacity(0.7))
                    .layoutPriority(1)
                    .accessibilityHidden(true)
            }
        }
        if summaryAvailable {
            Button(action: toggleSummary) { content.contentShape(Rectangle()) }
                .buttonStyle(TitlePressStyle())
                .accessibilityLabel("Task summary")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("agent-summary-button")
        } else {
            content
        }
    }

    /// Plan links open the plan here, approved through this chat; other app
    /// pages open the way a link from outside does; everything else leaves.
    private func open(link url: URL) {
        switch AppLink(url) {
        case .plan(let target): planLink = target
        case .session(_, session.sessionId): break
        default: if !PushNotifications.shared.open(url) { openURL(url) }
        }
    }

    /// Asking whoever can sign this conversation's signed-out agent in, when the viewer can't.
    private func signInAskRow(for row: ChatRow) -> HintRow.Ask? {
        let runtimeId = session.runtimeId ?? session.runtime?.id
        let admin = store.teams.first { $0.id == session.teamId }?.isAdministrator ?? false
        let devices = store.agentDevicesLoaded ? store.agentDevices : nil
        guard let runtimeId, let label = row.signInAsk(error: session.error, runtimeId: runtimeId, runtimes: store.runtimes, devices: devices, isAdministrator: admin)
        else { return nil }
        let session = session
        return HintRow.Ask(label: label, reply: { session.signInAsk?.runtimeId == runtimeId ? session.signInAsk : nil }) {
            Task { await session.askSignIn(runtimeId: runtimeId) }
        }
    }

    /// The agent this conversation runs on, when the catalog lists it.
    private var conversationRuntime: RuntimeInstance? {
        let id = session.runtimeId ?? session.runtime?.id
        return store.runtimes.first { $0.id == id }
    }

    /// The composer, with what waits on the owner of a shared computer and any queued messages above it.
    private var composer: some View {
        VStack(spacing: 0) {
            if let suggestion = session.promptSuggestion, draft.isEmpty, !session.isStreaming,
               session.canSubmit, session.failedSubmission == nil {
                SuggestionChip(text: suggestion) { draft = suggestion }
            }
            if !session.queued.isEmpty || !session.serverQueued.isEmpty || session.queueHold != nil {
                QueuedStrip(
                    items: session.queued.enumerated().map { .init(id: "local.\($0.offset)", text: $0.element, steering: false) }
                        + session.serverQueued.map { .init(id: $0.id, text: $0.text, steering: session.steeringQueued.contains($0.id)) },
                    hold: session.queueHold,
                    canSteer: session.canSteer,
                    onEdit: { id in
                        Task {
                            guard let text = await takeBack(id) else { return }
                            draft = [draft, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
                        }
                    },
                    onSteer: { id in Task { await session.steerQueued(id) } },
                    onRemove: { id in Task { _ = await takeBack(id) } }
                )
            }
            ChatComposerBar(
                text: $draft,
                isStreaming: session.isStreaming,
                canSend: session.canSubmit,
                canStop: session.canCancel,
                // While the agent cannot take a message, the button queues it.
                sendsDuringTurn: session.isNativeRuntime && !session.sendQueues,
                canSteer: session.canSteer,
                allowsAttachments: !session.canSteer,
                editRequest: $session.editingSubmission,
                mentions: MentionSource(
                    teamId: session.teamId,
                    // Only someone who may change the session's devices can bring one in,
                    // and a Task under a Bot has none of its own to change.
                    devices: session.canManage && !session.followsBot ? store.credentialCatalog?.scoped(to: .devices).allItems ?? [] : [],
                    pickDevice: { device in
                        var selection = session.credentialAccess ?? CredentialSelection()
                        if !selection.contains(device) { selection.toggle(device); session.setCredentials(selection) }
                    },
                    sessions: store.mentionableSessions(teamId: session.teamId, excluding: session.sessionId),
                    refresh: {
                        async let devices: () = store.loadCredentialOptions()
                        await store.loadMentionableSessions(teamId: session.teamId)
                        await devices
                    }
                ),
                voiceTeamId: session.teamId,
                onSend: { session.send($0) },
                onStop: { session.stop() }
            ) {
                if session.canManage { ComposerControls(
                    selection: Binding(
                        get: { (session.credentialAccess ?? CredentialSelection()).reaching(store.credentialCatalog) },
                        set: { session.setCredentials($0) }
                    ),
                    mode: Binding(get: { session.permissionMode }, set: { session.setPermissionMode($0) }),
                    session: session,
                    onMove: moveRuntime
                ) }
            }
        }
    }

    /// Takes a queued message back; its text, unless its turn already started.
    private func takeBack(_ id: String) async -> String? {
        if id.hasPrefix("local."), let index = Int(id.dropFirst(6)), session.queued.indices.contains(index) {
            let text = session.queued[index]
            session.removeQueued(at: index)
            return text
        }
        let text = session.serverQueued.first { $0.id == id }?.text
        return await session.unqueue(id) ? text : nil
    }

    /// UIKit owns the iOS transcript's layout and reading position.
    @ViewBuilder
    private var transcript: some View {
        #if os(iOS)
        TranscriptList(rows: showsTranscript ? rows : [], submittedRowID: session.lastSubmittedRowID, sessionID: session.sessionId,
                       composer: AnyView(composer.environment(store).readableWidth()), placeholder: AnyView(placeholder),
                       jump: jump, topInset: ReadAloud.shared.capsuleInset(in: session.sessionId)) { row in
            AnyView(rowView(row)
                .padding(.horizontal, 16)
                .padding(.bottom, rowSpacing(row))
                .readableWidth())
        }
        // Under the bars too: the collection insets itself by the safe area,
        // and rows scroll beneath the bar's edge effect rather than being cut.
        .ignoresSafeArea(.all, edges: .bottom)
        .ignoresSafeArea(.container, edges: .top)
        #else
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(rows) { row in
                    rowView(row)
                        .id(row.id)
                        .padding(.horizontal, 16)
                        .padding(.bottom, rowSpacing(row))
                }
            }
            .padding(.top, 12)
        }
        .defaultScrollAnchor(.bottom)
        .onScrollGeometryChange(for: CGPoint.self) { geometry in
            geometry.contentOffset
        } action: { oldOffset, newOffset in
            guard oldOffset != newOffset else { return }
            UIEventLog.chatScroll(sessionId: session.sessionId, contentOffset: newOffset)
        }
        .scrollDismissesKeyboard(.interactively)
        #endif
    }

    /// Whether the row is the message's last text, where its reactions go.
    private func isLastText(_ rowId: String, of messageId: String) -> Bool {
        guard let message = session.messages.last(where: { $0.id == messageId }),
              let last = message.parts.lastIndex(where: {
                  if case .text(let p) = $0 { return !p.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                  return false
              }) else { return false }
        return rowId == "text.\(messageId).\(last)"
    }

    /// Whether the agent is still on the message: its turn runs, or a step waits
    /// for approval. Until it is done, the message takes no reactions.
    private func inProgress(_ messageId: String) -> Bool {
        guard let message = session.messages.last(where: { $0.id == messageId }) else { return false }
        if session.isStreaming, message.id == session.messages.last?.id { return true }
        return message.parts.contains {
            if case .tool(let t) = $0 { return t.state == .approvalRequested }
            return false
        }
    }

    /// Opens the picker for the message; nil where the viewer cannot react.
    private func addReaction(to messageId: String) -> (() -> Void)? {
        guard session.reactions.viewer != nil else { return nil }
        return { reactingTo = ReactionTarget(id: messageId) }
    }

    /// The long-press menu's Read aloud entry for a finished reply: it reads the
    /// whole reply, every text part of the message, or stops it (#6007).
    private func readAloud(_ messageId: String) -> ReadAloudAction {
        let reader = ReadAloud.shared
        let sessionId = session.sessionId
        return ReadAloudAction(isReading: { reader.isReading(messageId) }) { [session] stopping in
            if stopping { return reader.stop() }
            guard let message = session.messages.last(where: { $0.id == messageId }) else { return }
            let text = message.parts.compactMap { part -> String? in
                if case .text(let p) = part { return p.text }
                return nil
            }.joined(separator: "\n\n")
            reader.read(text, messageId: messageId, sessionId: sessionId)
        }
    }

    /// A message's reactions, with a button to add one next to them.
    private func reactions(on messageId: String, trailing: Bool) -> some View {
        let server = session.messages.last { $0.id == messageId }?.reactions ?? []
        return MessageReactionsView(reactions: session.reactions, messageId: messageId, server: server,
                                    trailing: trailing, onAdd: addReaction(to: messageId))
    }

    private func rowSpacing(_ row: ChatRow) -> CGFloat {
        switch row {
        case .assistantText: 28
        case .user, .sending, .failed: 22
        case .timestamp: 14
        case .reasoning, .tool, .toolRun, .work, .memory, .memoryRecall, .downloads: 14
        case .activity, .hint, .event: 18
        case .answered: 6
        case .channel: 0
        case .question: 14
        }
    }

    @ViewBuilder
    private func rowView(_ row: ChatRow) -> some View {
        switch row {
        case .timestamp(_, let date):
            TimestampLabel(date: date)
        case .user(let id, let messageId, let text, let images, let sender, let transfers):
            VStack(alignment: .trailing, spacing: 6) {
                // A steering receipt is part of the agent's message, not one of its own.
                let reacts = !id.hasPrefix("steering.")
                UserBubble(text: text, images: images, sender: sender, transfers: transfers, session: session)
                    .environment(\.addReaction, reacts ? addReaction(to: messageId) : nil)
                if reacts { reactions(on: messageId, trailing: true) }
            }
        case .assistantText(let id, let messageId, let text, let streaming):
            let done = !inProgress(messageId)
            VStack(alignment: .leading, spacing: 6) {
                AssistantMarkdown(text: text, streaming: streaming, onLink: open(link:),
                                  resolveTransfer: { try await session.transferGroup($0) })
                    .environment(\.visualizePrompt, { draft = $0 })
                    .environment(\.addReaction, done ? addReaction(to: messageId) : nil)
                    .environment(\.readAloud, done ? readAloud(messageId) : nil)
                    .frame(maxWidth: .infinity, alignment: .leading)
                // Once, under the answer's last text, as Desktop puts them under the message.
                if done, isLastText(id, of: messageId) { reactions(on: messageId, trailing: false) }
            }
        case .reasoning(_, let part):
            ReasoningTile(part: part)
        case .tool(_, let messageId, let part, let canDecide):
            if part.secretRequest != nil {
                SecretCard(part: part, reply: session.reply(after: messageId), session: session)
            } else if part.isIntegrationRequest, !session.isAnswered(part) {
                IntegrationActions(part: part, session: session)
            } else if let reference = ThreadReference(part) {
                AgentThreadBadge(reference: reference, teamId: session.teamId, agents: referencedAgents, onLink: open(link:))
            } else if let card = ToolCard(part) {
                ToolCardView(card: card) { openCard = card }
            } else {
                ToolCallRow(
                    part: part,
                    canDecide: canDecide,
                    session: session,
                    onOpen: { toolDetail = part }
                )
            }
        case .toolRun(_, _, let items, let live):
            ToolRunView(items: items, live: live, session: session, onOpen: { toolDetail = $0 })
        case .work(_, let inner, let duration):
            WorkGroup(rows: inner, duration: duration) { innerRow in
                AnyView(rowView(innerRow))
            }
        case .memory(_, let created, let updated):
            MemoryPill(created: created, updated: updated)
        case .memoryRecall(_, let entries, let fetched):
            MemoryRecallPill(entries: entries, fetched: fetched)
        case .question(let question):
            VStack(alignment: .leading, spacing: 4) {
                QuestionBubble(question: question) { round = InboxRound(only: question) }
                if let failure = questions?.failures[question.id] {
                    Text(verbatim: failure).font(.footnote).foregroundStyle(.red)
                        .accessibilityIdentifier("chat.decision.failure")
                }
            }
        case .downloads(_, let groupId):
            TransferCard(groupId: groupId, fromUser: false, session: session)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .activity(let text, let live):
            ActivityRow(text: text, live: live)
        case .sending:
            if let sending = session.sending {
                SendingBubble(submission: sending.submission, progress: sending.progress, onCancel: session.cancelSending)
            }
        case .failed(let error):
            if let submission = session.failedSubmission {
                FailedBubble(submission: submission, reason: ComputerPresence.of(conversationRuntime?.local, devices: nil).reword(error), onRetry: session.retryFailed, onEdit: session.editFailed,
                             ask: signInAskRow(for: row),
                             onSwitchRuntime: session.canManage && AgentChatAPI.switchRuntimeErrors.contains(error ?? "") ? { showRuntimes = true } : nil)
            }
        case .hint(let id, let text, let isError):
            // A runtime that can't take the turn: moving the conversation is the way on.
            HintRow(
                text: text, isError: isError,
                onSwitchRuntime: session.canManage && (id == "runtime-offline" || AgentChatAPI.switchRuntimeErrors.contains(text)) ? { showRuntimes = true } : nil,
                ask: signInAskRow(for: row),
                onRetry: session.failedTurn?.rowId == id ? { session.retryFailedTurn() } : nil,
                copyText: isError ? ChatRow.failureReport(rowId: id, in: session.messages) : nil
            )
        case .event(_, let event):
            EventLine(event: event, onLink: open(link:), teamId: session.teamId)
        case .answered(_, let question):
            AnsweredLine(question: question, onLink: open(link:), resolveTransfer: { try await session.transferGroup($0) })
        case .channel:
            EmptyView()
        }
    }
}

// MARK: - Rows

struct UserBubble: View {
    let text: String
    var images: [String] = []
    var sender: ChatMessage.Sender?
    var transfers: [TransferUpload] = []
    var session: ChatSession?

    @State private var expanded = false
    @Environment(\.transcriptReadingInteraction) private var readingInteraction
    @State private var thumbnails: [AttachmentRefs.Ref: AttachmentImage] = [:]
    /// The tapped chip's uploaded file, until its card opens it.
    @State private var openingRef: AttachmentRefs.Ref?
    /// The inline photo the pager is showing, and all of them.
    @State private var photo: URL?
    @State private var photos: [URL] = []

    private var attachments: AttachmentRefs {
        AttachmentRefs(photos: images.count, transfers: transfers)
    }

    #if canImport(UIKit)
    private static let thumbnailCache = NSCache<NSString, UIImage>()
    #endif

    /// Photos sent in the message itself are on hand: their chips need no loading.
    private func inlineThumbnails(_ referenced: Set<AttachmentRefs.Ref>) -> [AttachmentRefs.Ref: AttachmentImage] {
        var found: [AttachmentRefs.Ref: AttachmentImage] = [:]
        #if canImport(UIKit)
        for (ref, url) in zip(attachments.inlineRefs, images) where referenced.contains(ref) {
            // Decoding on every body evaluation would repeat while scrolling.
            if let cached = Self.thumbnailCache.object(forKey: url as NSString) {
                found[ref] = cached
            } else if let thumbnail = Self.data(url).flatMap(UIImage.init(data:))?
                .preparingThumbnail(of: CGSize(width: 42, height: 42)) {
                Self.thumbnailCache.setObject(thumbnail, forKey: url as NSString)
                found[ref] = thumbnail
            }
        }
        #endif
        return found
    }

    private static func data(_ url: String) -> Data? {
        url.firstIndex(of: ",").flatMap { Data(base64Encoded: String(url[url.index(after: $0)...])) }
    }

    /// Shows the inline photos in the pager, starting at `index`.
    private func openPhoto(_ index: Int) {
        let urls: [URL?] = images.enumerated().map { offset, url in
            guard let data = Self.data(url) else { return nil }
            let file = TransferFiles.localFile("\(data.hashValue)-\(offset)", extension: "jpg")
            return (try? data.write(to: file)) != nil ? file : nil
        }
        guard urls.indices.contains(index), let start = urls[index] else { return }
        photos = urls.compactMap(\.self)
        photo = start
    }

    private func openReference(_ url: URL) {
        guard let ref = AttachmentRefs.Ref(url: url) else { return }
        if let index = attachments.inlineRefs.firstIndex(of: ref) { openPhoto(index) } else { openingRef = ref }
    }

    var body: some View {
        let attachments = attachments
        let referenced = attachments.referenced(in: text)
        VStack(alignment: .trailing, spacing: 6) {
            if let sender {
                HStack(spacing: 6) {
                    if let url = sender.avatar {
                        CachedAsyncImage(url: url) { image in image.resizable().scaledToFill() } placeholder: { LucideIcon("circle-user-round") }
                            .frame(width: 20, height: 20).clipShape(Circle())
                    }
                    Text(sender.name).font(.caption).foregroundStyle(Theme.muted)
                }
            }
            if !images.isEmpty {
                // Four or more are wider than a phone's column, so the row scrolls.
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(images.enumerated()), id: \.offset) { index, url in
                            let ref = attachments.inlineRefs[index]
                            Button { openPhoto(index) } label: {
                                DataURLImage(url: url)
                                    .frame(width: 84, height: 84)
                                    .modifier(AttachmentTileShape(badge: referenced.contains(ref) ? ref.number : nil))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .defaultScrollAnchor(.trailing, for: .alignment)
                .scrollBounceBehavior(.basedOnSize)
            }
            if let session {
                ForEach(Array(transfers.enumerated()), id: \.element.groupId) { index, transfer in
                    // Nothing is left to draw when the message shows every file itself.
                    if transfer.shownInline.isEmpty || !transfer.cardFiles.isEmpty {
                        TransferCard(groupId: transfer.groupId, fromUser: true, session: session, names: transfer.cardFiles.map(\.fileName),
                                     shownInline: transfer.shownInline)
                            .referencing(AttachmentReferences(refs: attachments, groups: index..<index + 1, referenced: referenced,
                                                              opening: $openingRef) { thumbnails[$0] = $1 },
                                         sizes: transfer.sizes)
                    }
                }
            }
            if !text.isEmpty {
                let preview = MessagePreview.head(of: text)
                let folded = preview != nil && !expanded
                VStack(alignment: .leading, spacing: 8) {
                    // Folded, a selection would copy the preview instead of the message.
                    PlainMessageText(text: folded ? preview ?? text : text, selectable: !folded, sent: true,
                                     attachments: attachments,
                                     thumbnails: thumbnails.merging(inlineThumbnails(referenced)) { $1 },
                                     onLink: openReference)
                    if preview != nil {
                        Button(expanded ? "Show less" : "Show more") {
                            // Like a step disclosure: a reading interaction,
                            // applied in one layout rather than animated.
                            disclose(readingInteraction) { expanded.toggle() }
                        }
                        .font(Theme.Text.label.weight(.medium))
                        .foregroundStyle(Theme.onSentBubble.opacity(0.8))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(Theme.sentBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 56)
        #if os(iOS)
        .fullScreenCover(isPresented: Binding(get: { photo != nil }, set: { if !$0 { photo = nil } })) {
            if let photo { MediaPager(urls: photos, current: photo) }
        }
        #endif
    }
}

/// The user's message while its attachments upload: what they sent, how far
/// the upload is, and a way to take it back.
struct SendingBubble: View {
    let submission: ComposerSubmission
    let progress: Progress
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !submission.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(submission.attachments) { attachment in
                            AttachmentPreview(attachment: attachment)
                                .frame(width: 84, height: 84)
                                .modifier(AttachmentTileShape())
                        }
                    }
                }
                .defaultScrollAnchor(.trailing, for: .alignment)
                .scrollBounceBehavior(.basedOnSize)
            }
            if !submission.text.isEmpty {
                PlainMessageText(text: MessagePreview.head(of: submission.text) ?? submission.text, selectable: false, sent: true)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .background(Theme.sentBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            HStack(spacing: 10) {
                UploadProgressBar(progress: progress)
                Button("Cancel", action: onCancel).font(Theme.Text.label)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 56)
    }
}

/// How far a sending message has got: a short bar that fills as its files go
/// out, and sweeps while there is no share to show (the size is not known yet,
/// or every byte is out and the server is answering). It goes with the
/// sending message once the server has taken it.
struct UploadProgressBar: View {
    let progress: Progress

    var body: some View {
        // Progress is read, not stored: the bar re-reads it twice a second and
        // eases across each step, so the fill keeps moving between reads.
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in bar(progress.uploadedFraction) }
    }

    private func bar(_ fraction: Double?) -> some View {
        Capsule().fill(Theme.sunken)
            .overlay(alignment: .leading) {
                if let fraction {
                    GeometryReader { box in
                        Capsule().fill(Theme.brand)
                            .frame(width: box.size.width * fraction)
                            .animation(.linear(duration: 0.5), value: fraction)
                    }
                } else {
                    UploadSweep()
                }
            }
            .clipShape(Capsule())
            .frame(width: 72, height: 3)
            .accessibilityElement()
            .accessibilityIdentifier("upload.progress")
            .accessibilityLabel("Uploading")
            .accessibilityValue(fraction?.formatted(.percent.precision(.fractionLength(0))) ?? "")
    }
}

/// A segment crossing the bar again and again while the upload's size is unknown.
private struct UploadSweep: View {
    @State private var crossed = false

    var body: some View {
        GeometryReader { box in
            Capsule().fill(Theme.brand)
                .frame(width: box.size.width * 0.4)
                .offset(x: crossed ? box.size.width : -box.size.width * 0.4)
        }
        .onAppear {
            withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: false)) { crossed = true }
        }
    }
}

extension ChatRow {
    /// Whether the row offers to ask whoever can sign the agent in: the signed-out error line, or the
    /// message that error refused, which shows in place of the line (#6055).
    func asksSignIn(error: String?) -> Bool {
        let signedOut = AgentChatAPI.Conflict.runtimeLoginRequired.errorDescription
        switch self {
        case .failed: return error != nil && error == signedOut
        case .hint(_, let text, _): return text == signedOut
        default: return false
        }
    }

    /// What the row asks, when it offers to and the viewer can't sign the agent in themselves.
    func signInAsk(error: String?, runtimeId: String?, runtimes: [RuntimeInstance], devices: [AgentDevice]?, isAdministrator: Bool) -> String? {
        asksSignIn(error: error) ? RuntimeInstance.signInAsk(runtimeId, runtimes: runtimes, devices: devices, isAdministrator: isAdministrator) : nil
    }
}

/// A message the server never took, kept where it was sent as messaging apps
/// do: marked as not sent, with the reason, to send again as it is or take back to edit.
struct FailedBubble: View {
    let submission: ComposerSubmission
    let reason: String?
    let onRetry: () -> Void
    let onEdit: () -> Void
    /// Set when the message was refused because the agent is signed out and someone else can sign it in.
    var ask: HintRow.Ask? = nil
    /// Set when another runtime is the way past the refusal.
    var onSwitchRuntime: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !submission.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(submission.attachments) { attachment in
                            AttachmentPreview(attachment: attachment)
                                .frame(width: 96, height: 96)
                                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                    }
                }
                .defaultScrollAnchor(.trailing, for: .alignment)
                .scrollBounceBehavior(.basedOnSize)
            }
            if !submission.text.isEmpty {
                PlainMessageText(text: MessagePreview.head(of: submission.text) ?? submission.text, selectable: false, sent: true)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .background(Theme.sentBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            HStack(spacing: 14) {
                Label("Not sent", image: "lucide-circle-alert")
                    .foregroundStyle(.red)
                Button("Retry", action: onRetry)
                Button("Edit", action: onEdit)
            }
            .font(Theme.Text.label)
            if let reason {
                Text(reason)
                    .font(Theme.Text.caption)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.trailing)
            }
            if let onSwitchRuntime {
                SwitchRuntimeButton(action: onSwitchRuntime)
            }
            if let status = ask?.status {
                Text(status)
                    .font(Theme.Text.caption)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.trailing)
            }
            if let ask, !ask.asked {
                // The ink fill and surface label of the desktop's Take over: the accent
                // is near white in dark mode, under the prominent style's white label.
                Button(action: ask.action) {
                    Label { Text(ask.label) } icon: { Image("lucide-hand") }
                        .foregroundStyle(Theme.surface)
                }
                .font(Theme.Text.label.weight(.medium))
                .buttonStyle(.borderedProminent)
                .tint(Theme.brand)
                .controlSize(.small)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 56)
    }
}

/// Renders a `data:` image URL (what user photos are stored as).
struct DataURLImage: View {
    let url: String

    var body: some View {
        #if canImport(UIKit)
        if let comma = url.firstIndex(of: ","), let data = Data(base64Encoded: String(url[url.index(after: comma)...])),
           let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFill()
                .accessibilityLabel("Attached image")
        } else {
            Theme.bubble
        }
        #else
        Theme.bubble
        #endif
    }
}

/// Centred timestamp between messages.
struct TimestampLabel: View {
    let date: Date

    var body: some View {
        (Date.now.timeIntervalSince(date) < 60 ? Text("Just now") : Text(ChatTime.label(for: date)))
            .font(Theme.Text.caption)
            .foregroundStyle(Theme.muted)
            .frame(maxWidth: .infinity)
            .padding(.top, 4)
            .accessibilityLabel(date.formatted(date: .abbreviated, time: .shortened))
    }
}

/// A grey note — "Stopped.", the runtime's status — or a red error line.
/// Both read from the same edge as the messages above them.
struct HintRow: View {
    let text: String
    var isError = false
    /// Set when another runtime is the way past this error.
    var onSwitchRuntime: (() -> Void)? = nil
    /// Set when someone else can sign this agent in for the viewer.
    var ask: Ask? = nil
    /// Set on the latest failed turn's line when its prompt can be resent.
    var onRetry: (() -> Void)? = nil
    /// Set on a failed turn's line: the report Copy puts on the clipboard.
    var copyText: String? = nil

    @State private var copied = false

    /// Asks them through their Inbox and a push; once asked, says so instead.
    struct Ask {
        let label: String
        /// Read in the row's own body: the transcript redraws a cell only when
        /// its row changes, so the answer has to be observed from inside it.
        let reply: () -> ChatSession.SignInAsk?
        let action: () -> Void
        var status: String? { reply()?.status }
        var asked: Bool { reply()?.asked == true }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 6) {
                if isError {
                    LucideIcon("triangle-alert").font(Theme.Text.caption)
                }
                Text(text).font(Theme.Text.label)
            }
            .foregroundStyle(isError ? Color.red : Theme.muted)
            if let status = ask?.status {
                Text(status).font(Theme.Text.label).foregroundStyle(Theme.muted)
            }
            if ask?.asked == false || onSwitchRuntime != nil || onRetry != nil || copyText != nil {
                HStack(spacing: 8) {
                    if let ask, !ask.asked {
                        DesignButton(ask.label, image: "lucide-hand", action: ask.action)
                            .font(Theme.Text.label.weight(.medium))
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                    }
                    if let onSwitchRuntime {
                        SwitchRuntimeButton(action: onSwitchRuntime)
                    }
                    if let onRetry {
                        DesignButton("Retry", image: "lucide-rotate-cw", action: onRetry)
                    }
                    if let copyText {
                        DesignButton(copied ? "Copied" : "Copy", image: copied ? "lucide-check" : "lucide-copy") {
                            UIPasteboard.general.string = copyText
                            copied = true
                        }
                        .contentTransition(.symbolEffect(.replace))
                    }
                }
                .font(Theme.Text.label.weight(.medium))
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Opens the runtime picker, which moves this conversation to the runtime chosen.
struct SwitchRuntimeButton: View {
    let action: () -> Void

    var body: some View {
        DesignButton("Switch runtime", image: "lucide-arrow-left-right", action: action)
            .font(Theme.Text.label.weight(.medium))
            .buttonStyle(.bordered)
            .controlSize(.small)
    }
}

/// A message another session, a linked resource or a trigger delivered: one
/// muted line — who sent it and its first line — that expands to the full text.
/// A channel's wake-up notice shows its newest post (or only "New messages in
/// #channel"): its body is the agent's input and never expands.
struct EventLine: View {
    let event: ChatMessage.Event
    var onLink: ((URL) -> Void)?
    /// The conversation's team, to link a channel notice to its channel.
    var teamId: String? = nil

    @State private var expanded = false
    @Environment(\.transcriptReadingInteraction) private var readingInteraction

    var body: some View {
        if let channelId = event.channelId {
            channelNotice(channelId)
        } else {
            disclosure
        }
    }

    @ViewBuilder
    private func channelNotice(_ channelId: String) -> some View {
        if let onLink, let teamId, let link = SessionLink.url(teamId: teamId, sessionId: channelId) {
            Button {
                if let post = event.post { ChannelPostJump.shared.pending[channelId] = post.id }
                onLink(link)
            } label: { channelLine.frame(minHeight: event.post == nil ? nil : 44).contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .accessibilityHint(event.post == nil ? "Opens the channel" : "Opens the channel at this post")
        } else {
            channelLine
        }
    }

    /// "#channel · avatar name first line +N more ↗": the preview gives way first, then
    /// the channel; the poster and the count stay.
    @ViewBuilder
    private var channelLine: some View {
        if let post = event.post {
            HStack(spacing: 6) {
                Text("#\(event.name)").fontWeight(.medium).foregroundStyle(Theme.body).layoutPriority(1)
                Text("·").foregroundStyle(Theme.faint)
                Group {
                    if let agentId = post.agentId {
                        AgentAvatar(agentId: agentId, runtime: post.runtime, size: 16, showBadge: false)
                    } else {
                        AvatarView(user: NuphosUser(id: "", email: "", name: post.sender.name, username: "",
                                                    avatarURL: post.sender.avatar?.absoluteString ?? ""), size: 16)
                    }
                }
                Text(post.sender.name).fontWeight(.medium).foregroundStyle(Theme.heading).fixedSize()
                Text(post.text.isEmpty ? "Sent a file" : post.text).foregroundStyle(Theme.body)
                if post.more > 0 {
                    Text("+\(post.more) more")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.body)
                        .padding(.horizontal, 6)
                        .frame(height: 18)
                        .background(Theme.heading.opacity(0.06), in: Capsule())
                        .fixedSize()
                }
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Theme.muted)
            }
            .font(Theme.Text.caption)
            .foregroundStyle(Theme.muted)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Text("New messages in #\(event.name)")
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var disclosure: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                disclose(readingInteraction) { expanded.toggle() }
            } label: {
                HStack(spacing: event.agentId == nil ? 5 : 8) {
                    if let agentId = event.agentId {
                        AgentAvatar(agentId: agentId, runtime: event.runtime)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(event.name).fontWeight(.medium).foregroundStyle(Theme.heading)
                            Text(event.text.prefix { $0 != "\n" })
                        }
                    } else {
                        if let logo = event.logo {
                            BrandLogo(name: logo, size: 13).foregroundStyle(Theme.heading)
                        } else {
                            Text(event.name.prefix(1).uppercased())
                                .font(.system(size: 8, weight: .semibold))
                                .foregroundStyle(Theme.surface)
                                .frame(width: 14, height: 14)
                                .background(Theme.muted, in: Circle())
                        }
                        Text(event.name).fontWeight(.medium).foregroundStyle(Theme.heading).layoutPriority(1)
                        Text(event.text.prefix { $0 != "\n" })
                    }
                    LucideIcon("chevron-right")
                        .font(.system(size: 9, weight: .semibold))
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(event.name): \(event.text.prefix { $0 != "\n" })")
            .accessibilityHint(expanded ? "Collapses the message" : "Shows the full message")
            if expanded {
                AssistantMarkdown(text: event.text, streaming: false, onLink: onLink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.hairline))
            }
        }
    }
}

/// "Memory updated" marker after a turn that saved something.
struct MemoryPill: View {
    let created: Int
    let updated: Int

    var body: some View {
        Label("Memory updated", image: "lucide-brain")
            .font(Theme.Text.caption.weight(.medium))
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Theme.sunken, in: Capsule())
    }
}

/// "Memory recalled · N" — expands to the memories the agent pulled in.
struct MemoryRecallPill: View {
    let entries: [ChatRow.MemoryEntry]
    let fetched: Int
    @State private var expanded = false
    @Environment(\.transcriptReadingInteraction) private var readingInteraction

    private var count: Int { max(entries.count, fetched) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                disclose(readingInteraction) { expanded.toggle() }
            } label: {
                HStack(spacing: 6) {
                    LucideIcon("brain").font(Theme.Text.micro.weight(.semibold))
                    Text("Memory recalled · \(count)").font(Theme.Text.caption.weight(.medium))
                    if !entries.isEmpty {
                        LucideIcon("chevron-right")
                            .font(Theme.Text.micro.weight(.bold))
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                    }
                }
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Theme.sunken, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(entries.isEmpty)

            if expanded {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(entries) { entry in
                        HStack(alignment: .top, spacing: 8) {
                            LucideIcon(systemName: entry.scope == "team" ? "person.2" : "person")
                                .font(Theme.Text.micro).foregroundStyle(Theme.muted).padding(.top, 3)
                            Text(entry.label).font(Theme.Text.label).foregroundStyle(Theme.body)
                        }
                    }
                }
                .padding(.top, 8)
                .padding(.leading, 4)
            }
        }
    }
}

/// Pull requests and issues linked to the conversation, pinned under its title.
struct ResourceStrip: View {
    let resources: [SessionResource]
    @Environment(\.openURL) private var openURL
    /// Merged and closed links no longer need attention, so they fold into one
    /// chip after the open ones, as on Desktop.
    @State private var showFinished = false

    var body: some View {
        let groups = resources.openFirst
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(groups.open) { chip($0) }
                if !groups.finished.isEmpty {
                    let label = SessionResource.finishedLabel(groups.finished)
                    Button { showFinished.toggle() } label: {
                        Text(label)
                            .foregroundStyle(Theme.muted)
                            .font(Theme.Text.caption)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(Theme.sunken, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(label), \(showFinished ? "hide" : "show") finished links")
                }
                if showFinished { ForEach(groups.finished) { chip($0) } }
            }
            .padding(.horizontal, 16)
        }
        .padding(.vertical, 6)
        .background(Theme.chatCanvas)
    }

    private func chip(_ resource: SessionResource) -> some View {
        Button { openURL(resource.url) } label: {
            HStack(spacing: 5) {
                BrandLogo(name: "logo-\(resource.provider)", size: 12)
                Text(resource.chip).fontWeight(.medium).foregroundStyle(Theme.heading)
                Text(resource.state.capitalized).foregroundStyle(tone(resource))
            }
            .font(Theme.Text.caption)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(Theme.sunken, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(resource.title), \(resource.state)")
    }

    private func tone(_ resource: SessionResource) -> Color {
        guard resource.provider == "github" else { return Theme.muted }
        switch resource.state {
        case "merged": return Theme.brandText
        case "closed": return .red
        default: return .green
        }
    }
}

/// The runtime's guess at the next message. Tapping it fills the composer,
/// where it can be edited or sent: Desktop's Tab-to-accept, for a phone.
struct SuggestionChip: View {
    let text: String
    var onUse: () -> Void

    var body: some View {
        HStack {
            Button(action: onUse) {
                HStack(spacing: 6) {
                    LucideIcon("sparkles").font(Theme.Text.micro)
                    Text(text).lineLimit(1).font(Theme.Text.label)
                }
                .foregroundStyle(Theme.body)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Theme.sunken, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Use suggestion: \(text)")
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 6)
        .transition(.opacity)
    }
}

/// This person's messages waiting in the session queue, in the order they
/// run, as on Desktop: each can go into the running turn, come back to the
/// composer to edit (tap), or be taken back. A usage hold on turns from
/// someone else (an agent or a Trigger) shows its status line alone.
struct QueuedStrip: View {
    struct Item: Identifiable, Equatable {
        let id: String
        let text: String
        let steering: Bool
    }
    let items: [Item]
    /// The usage limit holding the queue: the status line says so in place of the turn ahead.
    var hold: AgentChatAPI.QueueHold? = nil
    var canSteer = false
    var onEdit: (String) -> Void
    var onSteer: (String) -> Void
    var onRemove: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Group {
                if let hold { Text(hold.notice()) } else { Text("Queued messages · run after the turn ahead") }
            }
                .font(Theme.Text.micro)
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 4)
            ScrollView {
                VStack(spacing: 6) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        row(item, number: index + 1)
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: 136)
            .fixedSize(horizontal: false, vertical: items.count <= 3)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 6)
    }

    private func row(_ item: Item, number: Int) -> some View {
        HStack(spacing: 8) {
            Button { onEdit(item.id) } label: {
                HStack(spacing: 8) {
                    LucideIcon("text-cursor-input").font(Theme.Text.micro)
                    Text("\(number)").font(Theme.Text.micro).monospacedDigit().foregroundStyle(Theme.muted)
                    Text(item.text).lineLimit(1).font(Theme.Text.label)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Queued message \(number): \(item.text)")
            .accessibilityHint("Edit in the composer")
            if !item.id.hasPrefix("local.") {
                Button { onSteer(item.id) } label: {
                    Group {
                        if item.steering { ProgressView().controlSize(.mini) }
                        else { LucideIcon("corner-down-right").font(Theme.Text.micro.weight(.bold)) }
                    }
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canSteer || item.steering)
                .opacity(canSteer ? 1 : 0.35)
                .accessibilityLabel("Send into the running turn")
            }
            Button { onRemove(item.id) } label: {
                LucideIcon("x").font(Theme.Text.micro.weight(.bold))
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Take back")
        }
        .foregroundStyle(Theme.body)
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 4)
        .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

#if os(iOS)
extension View {
    /// The bar stays put while the transcript scrolls. Where the system
    /// minimizes it (iPhone Duo), each step resized the transcript and moved
    /// the composer docked under it.
    @ViewBuilder
    func keepsNavigationBar() -> some View {
        if #available(iOS 27.0, *) {
            toolbarMinimizationBehavior(.never, for: .navigationBar)
        } else {
            self
        }
    }
}
#endif

/// The message a reaction is being picked for.
private struct ReactionTarget: Identifiable {
    let id: String
}

/// A light press: the title fades while held, with no block of colour behind it.
private struct TitlePressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.5 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
