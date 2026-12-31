import SwiftUI
import UIKit

private enum HomeVerticalBarKey: UITraitBridgedEnvironmentKey {
    static let defaultValue = false

    static func read(from traitCollection: UITraitCollection) -> Bool {
        if #available(iOS 27.1, *) {
            return traitCollection.verticalBarEdge != .unspecified
        }
        return false
    }

    static func write(to mutableTraits: inout UIMutableTraits, value: Bool) {}
}

private extension EnvironmentValues {
    var homeHasVerticalBar: Bool { self[HomeVerticalBarKey.self] }
}

/// The signed-in shell shares its stores across three native home tabs.
/// The split view keeps conversation navigation and its keyboard behavior intact.
struct HomeView: View {
    @Environment(AuthSession.self) private var session
    let user: NuphosUser
    var firstBotChat: PushTarget? = nil

    @State private var page: HomePage = Self.initialPage
    @State private var showProfile = false
    @State private var resumeTwoFactor = false
    @State private var showNewBot = false
    @State private var showNewTask = false
    @State private var showNewGroupChat = false
    @State private var openAfterSheet: AgentPage.OpenChat?
    @State private var workspacePage: HomePage? = Self.initialWorkspacePage
    /// The computer whose screen a link asked for, until Computers & runtimes opens it.
    @State private var linkedDeviceId: String?
    @State private var store: AgentStore?
    @State private var plans: PlansStore?
    @State private var connectors: ConnectorsStore?
    /// The selected team's open questions: the Inbox page and its badge.
    @State private var inbox: OpenQuestions?
    /// Where the viewer is @mentioned in the selected team: listed and counted with the questions.
    @State private var mentions: ChannelMentions?
    /// The selected team's Boards and folders.
    @State private var boards: TeamBoardsStore?
    @State private var openChat: AgentPage.OpenChat?
    /// A Board link to a team this person is not in.
    @State private var boardLinkFailed = false
    @State private var computersLinkFailed = false

    init(user: NuphosUser, firstBotChat: PushTarget? = nil) {
        self.user = user
        self.firstBotChat = firstBotChat
        if firstBotChat != nil {
            _page = State(initialValue: .chats)
        }
    }
    @State private var botTask: ChatSession?
    @State private var showBotTask = false
    /// A desktop shows beside the open conversation, with the list put away meanwhile.
    @State private var desktopOpen = false
    @State private var windowWidth: CGFloat = 0
    @State private var visibleColumns: NavigationSplitViewVisibility = .all
    private var sidebarLayout: HomeSidebarLayout {
        HomeSidebarLayout(isPhone: UIDevice.current.userInterfaceIdiom == .phone,
                          isRegularWidth: sizeClass == .regular,
                          width: windowWidth)
    }
    private var hasSideBySideLayout: Bool { sidebarLayout == .sideBySide && !desktopOpen }
    private var usesConversationDrawer: Bool {
        sidebarLayout.usesDrawer(hasConversation: openChat != nil, desktopOpen: desktopOpen)
    }
    private var canToggleSidebar: Bool {
        usesConversationDrawer || (hasSideBySideLayout && openChat != nil)
    }
    // A drawer dismisses on selection or a tap outside. Keep the native
    // reveal button in the detail when the drawer is closed.
    private var showsSidebarToggle: Bool {
        canToggleSidebar && (!usesConversationDrawer || visibleColumns == .detailOnly)
    }
    private var columns: Binding<NavigationSplitViewVisibility> {
        NavigationSplitViewVisibility.homeSidebar($visibleColumns, allowsToggle: canToggleSidebar)
    }
    /// Collapsed, an open chat, question or board is on top even before a list is on screen to select it.
    private var compactColumn: Binding<NavigationSplitViewColumn> {
        Binding(get: { openChat != nil || (sizeClass == .regular && inbox?.selected != nil) || boards?.selectedId != nil ? .detail : .sidebar }) { column in
            // Back from a Bot's Task also reports the sidebar; it returns to the Bot chat.
            guard column == .sidebar, !showBotTask else { return }
            openChat = nil
            inbox?.selected = nil
            boards?.selectedId = nil
        }
    }
    private var desktopBeside: ((Bool) -> Void)? {
        guard sizeClass == .regular else { return nil }
        return { open in desktopOpen = open }
    }
    /// The window's, not a column's: a split view's columns report compact.
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.homeHasVerticalBar) private var hasVerticalBar
    @Environment(\.scenePhase) private var scenePhase
    /// Read the open chat and agent conversation. Here, not on their views:
    /// collapsed, SwiftUI ends a view's appearance while it stays on screen (#1440).
    @State private var chatReader = UUID()
    @State private var conversationReader = UUID()

    private var sheetUp: Bool {
        showProfile || showNewBot || showNewTask || showNewGroupChat || workspacePage != nil
            || PushNotifications.shared.pendingPlan != nil
    }

    private var canOfferUpdate: Bool {
        firstBotChat == nil && page.isHomeList && openChat == nil && openAfterSheet == nil && !sheetUp
    }

    var body: some View {
        // Collapses to a single stack when compact; side by side when wide,
        // such as iPhone Duo's inner display and iPad.
        NavigationSplitView(columnVisibility: columns, preferredCompactColumn: compactColumn) {
            Group {
                if let store, let plans, let connectors {
                    pageContent
                        .sheet(item: Bindable(PushNotifications.shared).pendingPlan) { target in
                            PlanLinkSheet(target: target) { PushNotifications.shared.pendingPlan = nil }
                        }
                        .environment(store)
                        .environment(plans)
                        .environment(connectors)
                        // The root content reappears after a pushed chat is
                        // popped; the enclosing NavigationStack never left.
                        .onAppear {
                            Analytics.shared.screen(page.rawValue, teamID: store.selectedTeam?.id)
                        }
                } else {
                    Theme.canvas
                }
            }
            .navigationSplitViewColumnWidth(min: 380, ideal: HomeSidebarLayout.columnWidth, max: 500)
            // The title and workspace actions stay above the native home tabs.
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            // No title: the team is shown and switched in Account.
            .toolbar(removing: showsSidebarToggle ? nil : .sidebarToggle)
            .toolbar {
                if #available(iOS 27.1, *), usesCoverToolbar {
                    // Give the system one item per slot in the Duo cover's vertical bar.
                    ToolbarItem(placement: .topBarTrailing) { accountButton.buttonStyle(.plain) }
                        .axisBehavior(.verticalPreferred)
                    ToolbarSpacer(.fixed, placement: .topBarTrailing)
                        .axisBehavior(.verticalPreferred)
                    ToolbarItem(placement: .topBarTrailing) { createAction }
                        .axisBehavior(.verticalPreferred)
                    ToolbarItem(placement: .topBarTrailing) { computersAction }
                        .axisBehavior(.verticalPreferred)
                } else if sizeClass != .regular || openChat != nil || hasSideBySideLayout {
                    // The account sits at the leading edge, on iPhone and in a wide layout alike;
                    // the actions stay trailing.
                    if sizeClass == .regular {
                        ToolbarItem(placement: .topBarLeading) {
                            Button { showProfile = true } label: {
                                AvatarView(user: user, size: 36).modifier(WhatsNewBadge()).frame(width: 40, height: 40)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Account")
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            HStack(spacing: 0) { homeActions(includeAccount: false) }.buttonStyle(.plain)
                        }
                        // Keep the system sidebar toggle separate from the action group.
                        if showsSidebarToggle { GlassGroupSpacer() }
                    } else {
                        ToolbarItem(placement: .topBarLeading) { accountButton.buttonStyle(.plain) }
                        ToolbarItem(placement: .topBarTrailing) {
                            HStack(spacing: 0) { homeActions(includeAccount: false) }.buttonStyle(.plain)
                        }
                    }
                }
            }
            #if DEBUG
            .onAppear { if ProcessInfo.processInfo.arguments.contains("-show-app-icons") { showProfile = true } }
            #endif
            .sheet(isPresented: $showNewTask, onDismiss: {
                if let openAfterSheet {
                    openChat = openAfterSheet
                    self.openAfterSheet = nil
                }
            }) {
                NavigationStack {
                    VStack(spacing: 0) {
                        ScrollView {
                            NewTaskWelcome(name: user.name)
                        }
                        .defaultScrollAnchor(.center, for: .alignment)
                        .frame(maxHeight: .infinity)
                        NewChatComposer(autoFocus: true, openChat: Binding(get: { nil }, set: { chat in
                            guard let chat else { return }
                            openAfterSheet = chat
                            showNewTask = false
                        }))
                        .readableWidth()
                        // Its room comes before the welcome's, so a long `@` list scrolls only when the page is full.
                        .layoutPriority(1)
                    }
                    .background(Theme.chatCanvas)
                    .navigationTitle("New Task")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            CancelToolbarButton { showNewTask = false }
                        }
                    }
                }
                .environment(store)
                .presentationDetents([.large])
            }
            // The new chat opens on Bots, where it is listed, once the sheet is gone.
            .sheet(isPresented: $showNewGroupChat, onDismiss: {
                if let openAfterSheet {
                    show(.chats)
                    openChat = openAfterSheet
                    self.openAfterSheet = nil
                }
            }) {
                NewGroupChatSheet { openAfterSheet = .init(channel: $0) }
                    .environment(store)
            }
            .onAppear { if TwoFactorView.takeResume() { resumeTwoFactor = true; showProfile = true } }
            .sheet(isPresented: $showProfile, onDismiss: { resumeTwoFactor = false }) {
                ProfileSheet(user: user, openTwoFactor: resumeTwoFactor)
            }
            .sheet(item: workspaceSheet) { destination in
                NavigationStack {
                    workspaceContent(destination)
                        .navigationTitle(destination == .runtimes ? Text("Computers & runtimes") : Text("Connectors"))
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button { workspacePage = nil } label: { LucideIcon("x") }
                                    .accessibilityLabel("Close")
                            }
                        }
                }
                .environment(store)
                .environment(connectors)
            }
            #if DEBUG
            .overlay {
                if CommandLine.arguments.contains("-preview-logos") { LogoPreviewGrid() }
            }
            #endif
        } detail: {
            // One stable root. Collapsed, swapping the column's root between
            // these views made a reopened chat appear and vanish at once: its
            // tasks were cancelled while it stayed on screen, never loading.
            NavigationStack {
            ZStack {
                if let channel = openChat?.channel {
                    ChannelView(
                        channel: channel,
                        onboardingTarget: firstBotChat.flatMap {
                            $0.sessionId == channel.channelId && $0.teamId == channel.teamId ? $0 : nil
                        },
                        openTask: { task, title in
                            guard let store else { return }
                            botTask = store.session(sessionId: task, title: title, teamId: channel.teamId)
                            showBotTask = true
                        },
                        onLeft: {
                            openChat = nil
                            Task { await store?.reload(afterChange: true) }
                        }
                    )
                        .id(channel.channelId)
                } else if let openChat, let chatSession = openChat.session {
                    ConversationView(session: chatSession, initialPrompt: openChat.prompt, onArchived: { self.openChat = nil })
                        .id(openChat.id)
                } else if page == .inbox, let inbox, let question = inbox.list.first(where: { $0.id == inbox.selected }) {
                    InboxQuestionView(inbox: inbox, question: question)
                        .id(question.id)
                } else if page == .boards, let boards, let boardId = boards.selectedId {
                    TeamBoardDetailView(store: boards, boardId: boardId, wide: sizeClass == .regular, canEdit: store?.selectedTeam?.canEdit == true)
                        .id("\(boards.teamId):\(boardId)")
                } else {
                    Theme.canvas.ignoresSafeArea()
                }
            }
            .toolbar {
                if sizeClass == .regular, openChat == nil, !hasSideBySideLayout {
                    ToolbarItemGroup(placement: .topBarTrailing) { homeActions(includeAccount: true) }
                }
            }
            .navigationDestination(isPresented: $showBotTask) {
                if let botTask {
                    ConversationView(session: botTask, onArchived: { showBotTask = false; self.botTask = nil; openChat = nil })
                        .onAppear { store?.follow(botTask) }
                        .onDisappear { store?.follow(nil) }
                }
            }
            }
        }
        // Keep the conversation full-width when the list cannot fit beside it.
        .navigationSplitViewStyle(HomeSplitStyle(drawer: usesConversationDrawer))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { windowWidth = $0 }
        .onChange(of: sidebarLayout, initial: true) { _, _ in resetSidebarVisibility() }
        .onChange(of: desktopOpen) { _, _ in resetSidebarVisibility() }
        #if !NUPHOS_SHARE_EXTENSION
        .onChange(of: visibleColumns) { previous, current in
            // Only an overlay obscures the composer. Keep typing in a side-by-side layout.
            guard usesConversationDrawer, previous == .detailOnly, current != .detailOnly else { return }
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        #endif
        // On the split view itself, so the detail column and pushed
        // destinations see the store too — not only pageContent.
        .environment(store)
        .environment(plans)
        .environment(connectors)
        // Wide, a conversation shows its desktop beside it, with the list put away meanwhile.
        #if os(iOS) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
        .modifier(WatchSessionBinding(store: store))
        .safeAreaInset(edge: .top, spacing: 0) {
            if CarVoiceBootstrap.enabled { CarVoicePhoneControls() }
        }
        .modifier(AppUpdatePrompt(atHome: canOfferUpdate))
        #endif
        .environment(\.desktopBeside, desktopBeside)
        .tint(Theme.heading)
        .onAppear {
            var token = session.token
            #if DEBUG
            if token == nil, CommandLine.arguments.contains("-preview-home") { token = "" }
            #endif
            if store == nil, let token {
                #if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
                if CarVoiceBootstrap.enabled, session === CarVoiceBootstrap.shared.auth {
                    store = CarVoiceBootstrap.shared.workspace(user: user, token: token)
                } else {
                    store = AgentStore(token: token, loadsHistory: !CommandLine.arguments.contains("-share-verification"))
                }
                #elseif DEBUG && targetEnvironment(simulator)
                store = AgentStore(token: token, loadsHistory: !CommandLine.arguments.contains("-share-verification"))
                #else
                store = AgentStore(token: token)
                #endif
                store?.me = ChatMessage.Sender(name: user.name, avatarURL: user.avatarURL)
                store?.userId = user.id
                plans = PlansStore(token: token)
                connectors = ConnectorsStore(token: token)
                if let firstBotChat, let store {
                    openChat = .init(channel: store.channel(
                        sessionId: firstBotChat.sessionId, title: firstBotChat.title, teamId: firstBotChat.teamId
                    ))
                }
            }
            #if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
            if CarVoiceBootstrap.enabled, let store { CarVoiceConnection.shared.attach(session, store: store) }
            #endif
            if let loginID = session.sharingLoginID, let token = session.token {
                store?.bindSharingLogin(loginID, token: token)
            }
        }
        .onChange(of: session.sharingLoginID, initial: true) { _, loginID in
            guard session.user?.id == user.id, let loginID, let token = session.token else { return }
            store?.bindSharingLogin(loginID, token: token)
        }
        // While a chat is open and the app active, it is read up to its newest
        // post, and it alone polls; becoming active again reads it at once.
        .onChange(of: scenePhase == .active ? openChat?.channel?.channelId : nil, initial: true) { _, id in
            readChat()
            store?.poll(id == nil ? nil : openChat?.channel)
        }
        // One opened at an older message is read once its reader gets down to the newest.
        .onChange(of: openChat?.channel.map { ChannelPostJump.shared.isBehind($0.channelId) }) { readChat() }
        // An agent's conversation the same way: read and polled while it is open and the app active.
        .onChange(of: scenePhase == .active ? openChat?.session?.sessionId : nil, initial: true) { _, id in
            store?.unread.setReading(id != nil, reader: conversationReader,
                                                 team: openChat?.session?.teamId ?? "", session: id ?? "")
            store?.follow(id == nil ? nil : openChat?.session)
        }
        .focusedSceneValue(\.newChat) {
            show(.agent)
            showNewTask = true
        }
        // Tasks lists no chat (#2708), and compact opens one by selecting its row, so a chat
        // opened from Tasks, as "Make this a Bot" opens one, opens on Bots instead.
        .onChange(of: openChat?.channel?.channelId) { _, id in
            guard id != nil, page == .agent else { return }
            page = .chats
        }
        .onChange(of: openChat?.id) { old, _ in
            if let old { ChannelPostJump.shared.leave(old) }
            if usesConversationDrawer || openChat == nil { resetSidebarVisibility() }
            showBotTask = false
            botTask = nil
        }
        .onChange(of: page) { oldPage, newPage in
            showBotTask = false
            botTask = nil
            inbox?.selected = nil
            boards?.selectedId = nil
            UIEventLog.pageTransition(from: oldPage.rawValue, to: newPage.rawValue)
            Analytics.shared.screen(newPage.rawValue, teamID: store?.selectedTeam?.id)
        }
        .task(id: page == .boards ? store?.selectedTeam?.id : nil) {
            guard page == .boards, let store, let team = store.selectedTeam?.id else { return }
            if boards?.teamId != team {
                boards = TeamBoardsStore(token: store.token, teamId: team)
            }
            await boards?.refresh()
        }
        // A Board link: its team, then the Boards page, then the Board. Each step runs this again.
        .task(id: boardLinkStep) { openPendingBoard() }
        .task(id: computersLinkStep) { openPendingComputers() }
        .alert("Could not load this Board.", isPresented: $boardLinkFailed) {}
        .alert("Could not open link", isPresented: $computersLinkFailed) {}
        // Polled while the app is active, as the desktop's badge is, so the count stays current on every page.
        .task(id: scenePhase == .active ? store?.selectedTeam?.id : nil) {
            guard scenePhase == .active, let store, let team = store.selectedTeam?.id else { return }
            if inbox?.teamId != team {
                inbox = OpenQuestions(token: store.token, teamId: team)
                mentions = ChannelMentions(token: store.token, teamId: team)
            }
            // Each on its own: a slow read of the mentions must not hold back the next questions.
            async let mentioned: Void = poll { await mentions?.refresh() }
            await poll { await inbox?.refresh() }
            await mentioned
        }
        // The workspace loads with the shell, not with one tab: a page opened first needs it too (#4040).
        .task(id: store != nil) {
            guard let store else { return }
            await store.loadTeams()
            guard !Task.isCancelled, let firstBotChat,
                  let team = store.teams.first(where: { $0.id == firstBotChat.teamId }) else { return }
            store.select(team: team)
        }
        .onChange(of: store?.selectedTeam?.id) { _, teamID in
            Analytics.shared.screen(page.rawValue, teamID: teamID)
            // The polling above replaces the Inbox only when there is a team: with none left, the
            // last one's questions would stay on its badge and an open question.
            if inbox?.teamId != teamID { inbox = nil; mentions = nil }
            if boards?.teamId != teamID { boards = nil }
        }
        // The widgets show what the Bots page shows, written whenever it changes (#5803).
        .onChange(of: store?.channelsLoaded == true ? store?.widgetBots : nil, initial: true) { _, bots in if let bots { store?.publishWidgets(bots) } }
        // Off the lists, a notification or link opens over the list it is on: Tasks lists no Bot,
        // chat or Bot's Task (#2708), so anything but a listed Task returns to Bots.
        .onChange(of: PushNotifications.shared.pendingTarget, initial: true) { _, target in
            guard let target, !page.isHomeList else { return }
            page = store?.listedConversations.contains { $0.sessionId == target.sessionId } == true ? .agent : .chats
        }
        .onChange(of: PushNotifications.shared.pendingConversations, initial: true) { _, show in
            guard show else { return }
            PushNotifications.shared.pendingConversations = false
            page = .agent
            openChat = nil
        }
    }

    private var boardLinkStep: String {
        let link = PushNotifications.shared.pendingBoard
        return [link?.teamId, link?.boardId, page.rawValue, store?.selectedTeam?.id, boards?.teamId, boards.map { "\($0.loaded) \($0.error != nil)" },
                store.map { "\($0.teams.count) \($0.teamsPhase)" }].map { $0 ?? "" }.joined(separator: "/")
    }

    private func openPendingBoard() {
        guard let link = PushNotifications.shared.pendingBoard, let store else { return }
        guard let team = store.teams.first(where: { $0.id == link.teamId }) else {
            // Not one of this person's teams. Say so once the list has been read, not while it loads.
            guard store.teamsPhase != .idle, store.teamsPhase != .loading else { return }
            PushNotifications.shared.pendingBoard = nil
            boardLinkFailed = true
            return
        }
        if store.selectedTeam?.id != team.id {
            store.select(team: team)
        } else if page != .boards {
            // An open chat stays up until the Board replaces it below. Closed here, a collapsed split
            // view pops and pushes back to back and can leave the Board blank.
            page = .boards
        } else if let boards, boards.teamId == team.id, boards.loaded || boards.error != nil {
            // Only once its list is read: selected sooner, a collapsed split view stays on the list.
            // A chat can be open over the Boards page; it would hide the Board.
            openChat = nil
            showBotTask = false
            boards.selectedId = link.boardId
            PushNotifications.shared.pendingBoard = nil
        }
    }

    private var computersLinkStep: String {
        let link = PushNotifications.shared.pendingComputers
        return [link?.teamId, link?.deviceId, store?.selectedTeam?.id, store.map { "\($0.teams.count) \($0.teamsPhase)" }]
            .map { $0 ?? "" }.joined(separator: "/")
    }

    private func openPendingComputers() {
        guard let link = PushNotifications.shared.pendingComputers, let store else { return }
        guard let team = store.teams.first(where: { $0.id == link.teamId }) else {
            // Not one of this person's teams, once the list has been read.
            if store.teamsPhase != .idle, store.teamsPhase != .loading {
                PushNotifications.shared.pendingComputers = nil
                computersLinkFailed = true
            }
            return
        }
        if store.selectedTeam?.id != team.id {
            store.select(team: team)
            return
        }
        linkedDeviceId = link.deviceId
        workspacePage = .runtimes
        PushNotifications.shared.pendingComputers = nil
    }

    private func resetSidebarVisibility() {
        visibleColumns = sidebarLayout.initialVisibility(hasConversation: openChat != nil, desktopOpen: desktopOpen)
    }

    private var usesCoverToolbar: Bool {
        UIDevice.current.userInterfaceIdiom == .phone && sizeClass == .compact && hasVerticalBar
    }

    /// DEBUG: allow UI checks to open a specific tab.
    private static var initialPage: HomePage {
        #if DEBUG
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "-page"), i + 1 < args.count, let page = HomePage(rawValue: args[i + 1]),
           page.isHomeList || page == .inbox || page == .boards {
            return page
        }
        #endif
        return .chats
    }

    private var accountButton: some View {
        Button { showProfile = true } label: {
            // Keep the portrait as large as the cover icon. The horizontal
            // toolbar adds its own inset on both sides of the 30 pt slot.
            AvatarView(user: user, size: 38)
                .modifier(WhatsNewBadge())
                .frame(width: usesCoverToolbar ? 38 : 30, height: usesCoverToolbar ? 38 : 44)
        }
        .accessibilityLabel("Account")
    }

    private func homeActionIcon(_ name: String, size: CGFloat) -> some View {
        // The monitor's ink is about 5 pt wider than the plus. Shift both glyphs
        // 1.25 pt toward the plus without moving their tap targets.
        LucideIcon(name, size: size)
            .padding(.trailing, usesCoverToolbar ? 0 : 2.5)
            .frame(width: 40, height: 44)
    }

    @ViewBuilder
    private func homeActions(includeAccount: Bool) -> some View {
        createAction
        computersAction
        if includeAccount { accountButton }
    }

    @ViewBuilder
    private var createAction: some View {
        // "+" makes what its tab lists: on Tasks a Task at once, on Bots a Bot or a group
        // chat, and on Inbox, which lists neither, any of them.
        if page == .agent {
            // A Menu with only a primary action, so it is laid out as the other tabs' "+" is.
            Menu {
            } label: {
                homeActionIcon("plus", size: 24)
            } primaryAction: {
                showNewTask = true
            }
            .frame(width: 40, height: 44)
            .accessibilityLabel("New Task")
            .disabled(store?.canStartTask != true)
        } else {
            Menu {
                // The sheet lives on the Bots page, where the new Bot is listed (#3947).
                Button { show(.chats); showNewBot = true } label: {
                    Label("New Bot", image: "home-tab-bots")
                }
                // As on Desktop, a team with no Bot yet starts with one.
                if store?.botsList.isEmpty == false {
                    Button { showNewGroupChat = true } label: {
                        Label("New Group Chat", image: "lucide-users")
                    }
                }
                if page == .inbox || page == .boards {
                    Button { showNewTask = true } label: {
                        Label("New Task", image: "home-tab-tasks")
                    }
                }
            } label: {
                homeActionIcon("plus", size: 24)
            }
            .frame(width: 40, height: 44)
            .accessibilityLabel("Create")
            .disabled(store?.canStartTask != true)
        }
    }

    private var computersAction: some View {
        Button { linkedDeviceId = nil; workspacePage = .runtimes } label: {
            homeActionIcon("monitor", size: 23)
        }
        .frame(width: 40, height: 44)
        .accessibilityLabel("Computers & runtimes")
        .disabled(store == nil)
    }

    private func poll(_ read: @MainActor () async -> Void) async {
        while !Task.isCancelled {
            await read()
            try? await Task.sleep(for: .seconds(15))
        }
    }

    /// Marks the open chat read while the app is active, unless what is below the message it was opened at is unseen.
    private func readChat() {
        let chat = scenePhase == .active ? openChat?.channel : nil
        store?.unread.setReading(chat != nil, reader: chatReader, team: chat?.teamId ?? "", session: chat?.channelId ?? "",
                                 caughtUp: chat.map { !ChannelPostJump.shared.isBehind($0.channelId) } ?? true)
    }

    /// The viewer moving to another page closes the open chat, but a Bot's stays on Bots. A link
    /// that moves the page sets it directly: it keeps the chat it opened, whichever lands first (#5389).
    private func show(_ newPage: HomePage) {
        if newPage != page, newPage != .chats || openChat?.channel == nil { openChat = nil }
        page = newPage
    }

    private var pageContent: some View {
        TabView(selection: Binding(get: { page }, set: show)) {
            Tab("Bots", image: "home-tab-bots", value: HomePage.chats) {
                homeList(.chats)
            }
            Tab("Tasks", image: "home-tab-tasks", value: HomePage.agent) {
                homeList(.agent)
            }
            .badge(store?.unreadTaskCount ?? 0)
            Tab("Inbox", image: "home-tab-inbox", value: HomePage.inbox) {
                InboxPage(inbox: inbox, mentions: mentions, viewerName: user.name.isEmpty ? user.email : user.name,
                          wide: sizeClass == .regular)
            }
            .badge((inbox?.waiting.count ?? 0) + (mentions?.list.count ?? 0))
            Tab("Boards", image: "home-tab-boards", value: HomePage.boards) {
                TeamBoardsPage(boards: boards, canEdit: store?.selectedTeam?.canEdit == true, wide: sizeClass == .regular)
            }
        }
    }

    private func homeList(_ tab: HomePage) -> some View {
        AgentPage(page: .constant(tab),
                  openChat: $openChat, showNewBot: tab == .chats ? $showNewBot : .constant(false),
                  insetSelection: hasSideBySideLayout,
                  holdsAlerts: sheetUp,
                  dismissDrawer: usesConversationDrawer ? { visibleColumns = .detailOnly } : nil)

    }

    @ViewBuilder
    private func workspaceContent(_ destination: HomePage) -> some View {
        switch destination {
        case .runtimes: RuntimesPage(linkedDeviceId: $linkedDeviceId)
        default: ConnectorsPage()
        }
    }

    /// The workspace sheet is handed the store, so it waits for one: opened from the
    /// toolbar there always is, but `-page` asks for it before the store is built.
    private var workspaceSheet: Binding<HomePage?> {
        Binding(get: { store == nil ? nil : workspacePage }, set: { workspacePage = $0 })
    }

    private static var initialWorkspacePage: HomePage? {
        #if DEBUG
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "-page"), i + 1 < args.count,
           let page = HomePage(rawValue: args[i + 1]), page == .runtimes || page == .connectors {
            return page
        }
        #endif
        return nil
    }

}

/// Splits trailing controls into separate glass groups. Before iOS 26
/// there are no glass groups to split.
private struct GlassGroupSpacer: ToolbarContent {
    var body: some ToolbarContent {
        if #available(iOS 26, *) {
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
        }
    }
}

extension ToolbarContent {
    /// Drops the shared glass behind an item that draws its own (iOS 26).
    @ToolbarContentBuilder
    func sharedBackgroundHidden() -> some ToolbarContent {
        if #available(iOS 26, *) {
            sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
    }
}

#Preview {
    HomeView(user: .preview).environment(AuthSession())
}

#if DEBUG
/// `-preview-logos`: every brand mark from the asset catalog, to eyeball
/// that Xcode rendered each SVG.
private struct LogoPreviewGrid: View {
    private var names: [String] {
        CredentialCatalog.providers.map(\.logo) + ["logo-claude", "logo-openai", "logo-grok", "logo-antigravity", "logo-opencode", "logo-deepseek"]
    }

    var body: some View {
        ScrollView {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 3), spacing: 20) {
                ForEach(names, id: \.self) { name in
                    VStack(spacing: 6) {
                        BrandLogo(name: name, size: 40).foregroundStyle(Theme.heading)
                        Text(name.replacingOccurrences(of: "logo-", with: "")).font(.system(size: 11)).foregroundStyle(Theme.muted)
                    }
                }
            }
            .padding(24)
        }
        .background(Theme.canvas)
    }
}
#endif

private struct HomeSplitStyle: NavigationSplitViewStyle {
    let drawer: Bool

    func makeBody(configuration: Configuration) -> some View {
        if drawer {
            ProminentDetailNavigationSplitViewStyle().makeBody(configuration: configuration)
        } else {
            AutomaticNavigationSplitViewStyle().makeBody(configuration: configuration)
        }
    }
}
