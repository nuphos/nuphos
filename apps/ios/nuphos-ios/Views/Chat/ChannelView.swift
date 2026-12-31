import MarkdownView
import SwiftUI

/// A chat: people and agents talking, as the desktop's `ChannelPane` shows it.
/// The conversation's transcript list keeps it at the latest post and docks
/// the composer; posts are bubbles, yours on the right.
struct ChannelView: View {
    @Bindable var channel: ChannelSession

    @Environment(AgentStore.self) private var store
    @Environment(\.openURL) private var openURL
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase
    /// Opens a Task over this chat by its id and title: the Bot's own, or one it dispatched.
    var onboardingTarget: PushTarget? = nil
    var openTask: (String, String) -> Void = { _, _ in }
    /// After the viewer leaves the chat from its members.
    var onLeft: () -> Void = {}
    /// Whether the viewer can open this 1:1 Bot's own Task: only once its
    /// `botSession` read succeeded.
    private var canOpenTask: Bool {
        guard let bot = channel.botId else { return false }
        return botSession?.sessionId == bot && botSession?.loaded == true && botSession?.loadError == nil
    }
    /// The Bot whose details show, opened from its name (#2983): this chat's own,
    /// or one of yours tapped in a group chat, on its post or among the members.
    @State private var shownBot: ChatSession?
    @State private var editingBot: ChatSession?
    /// A Bot tapped among the members: its details open once they have closed.
    @State private var memberBot: String?
    @State private var botSession: ChatSession?
    @State private var draft = ""
    /// Who else is in the chat, for an `@`; nil until read once.
    @State private var mentionable: [TeamMember]?
    /// The agents typing: those in a turn, as of the last read of this chat. See `inTurn`.
    @State private var typing: [ChannelAgent] = []
    /// Raises the keyboard when a reply is chosen.
    @State private var replyFocus = 0
    /// The post a quote was tapped for: scrolled to and flashed.
    @State private var jump: TranscriptJump?
    /// The older post being read back to.
    @State private var readingBackTo: String?
    @State private var flashed: String?
    /// The Bot's desktop, opened from the header as its Task page opens it.
    @State private var desktop: DesktopSession?
    /// The Bot whose agent is being switched, from the offline strip.
    @State private var switchingBot: ChatSession?
    @State private var openCard: ToolCard?
    /// A to-do, Inbox card or Trigger a post or a question named, open over the chat (#6602).
    @State private var opening: OpeningEntity?
    /// The question whose sheet is open, by `BotQuestion.id`, and the page a link in it opens once it closes.
    @State private var round: InboxRound?
    @State private var linkAfterAnswering: URL?
    @State private var switchError: String?
    /// Live voice availability and active 1:1 Bot voice call (#7392).
    @State private var voiceUsage: LiveVoiceUsage?
    @State private var liveCall: LiveVoiceSession?
    @State private var liveCallNotice: LiveVoiceSession.EndReason?
    @State private var liveCallNeedsSubscription = false
    private var botPresenceState: String? {
        channel.agents.first { $0.sessionId == channel.botId }?.presence?.state
    }

    private var pausedBox: AgentDevice? {
        guard botPresenceState != "online", botPresenceState != "busy" else { return nil }
        guard owns(channel.botId), store.selectedTeam?.id == channel.teamId,
              let runtimeId = botSession?.runtimeId,
              let deviceId = store.runtimes.first(where: { $0.id == runtimeId })?.local?.deviceId else { return nil }
        return store.agentDevices.first {
            $0.deviceId == deviceId && NewBox.resumable(state: $0.box?.state ?? "")
        }
    }

    /// Only an agent's owner can move it to another agent.
    private func owns(_ agentId: String?) -> Bool {
        guard let viewerId = channel.viewerId else { return false }
        return channel.agents.contains { $0.sessionId == agentId && $0.ownerId == viewerId }
    }

    /// The Bot this is the 1:1 chat of, when its owner can open its desktop now.
    private var desktopBot: String? { channel.botId.flatMap { canOpenDesktop(of: $0) ? $0 : nil } }

    private func canOpenDesktop(of bot: String) -> Bool {
        store.conversations.first(where: { $0.sessionId == bot })?.ownsChat == true
            && store.observations.value(team: channel.teamId, session: bot)?.canOpenDesktop == true
    }

    /// Under the Bot's name only when it cannot answer yet: its computer is
    /// starting, paused or offline. Otherwise the name stands alone.
    private var state: String? {
        guard let bot = channel.botId else { return nil }
        if channel.wakingPostId != nil { return String(localized: "Starting computer…") }
        if pausedBox != nil { return String(localized: "Paused") }
        if let presence = channel.agents.first(where: { $0.sessionId == bot })?.presence, presence.state == "offline" {
            return presence.tag.word
        }
        return nil
    }

    @State private var membersOpen = false

    /// A Bot's chat opens its details; a group chat lists its Bots.
    private func openDetails() {
        if channel.botId != nil { shownBot = botSession } else { membersOpen = channel.loaded }
    }

    /// A Bot in this chat opens its details from its name; its Task and settings
    /// stay with its owner.
    private func openBot(_ id: String) -> () -> Void {
        { shownBot = id == channel.botId ? botSession : session(of: id, title: channel.agents.first { $0.sessionId == id }?.title ?? "") }
    }

    /// From the Bot's row when the list has it, so its details show what it runs
    /// before the Bot's own read lands, and if that read fails.
    private func session(of id: String, title: String) -> ChatSession {
        store.bots.first { $0.sessionId == id }.map(store.session(for:))
            ?? store.session(sessionId: id, title: title, teamId: channel.teamId)
    }

    /// The Bot's details: its card, then what its own Task's summary lists.
    private func details(of bot: ChatSession) -> some View {
        let agent = channel.agents.first { $0.sessionId == bot.sessionId }
        let title = agent?.title ?? channel.title
        let faces = agent.map { [ChatFace(id: $0.sessionId, name: $0.title, avatarURL: nil,
                                          agent: .init(avatar: $0.avatar, avatarBackground: $0.avatarBackground, provider: $0.provider))] } ?? channel.faces
        let openable = bot.sessionId == channel.botId ? canOpenTask : owns(bot.sessionId)
        let lead = VStack(spacing: 16) {
            BotDetailsCard(faces: faces, title: title, openTask: openable ? { open(bot.sessionId, title: title) } : nil,
                           openDesktop: canOpenDesktop(of: bot.sessionId) ? {
                               shownBot = nil
                               desktop = DesktopSession(teamId: channel.teamId, sessionId: bot.sessionId, token: store.token)
                           } : nil,
                           edit: bot.ownsChat ? { editingBot = bot } : nil)
            BotRuntimeCard(bot: bot) { runtime in
                Task {
                    do { try await bot.move(to: runtime); await store.reload() }
                    catch { switchError = error.localizedDescription }
                }
            }
        }
        let access = bot.loadDenied ? nil : AnyView(BotAccessCard(bot: bot))
        return AgentSummaryPanel(session: bot, close: { shownBot = nil }, archive: {}, lead: AnyView(lead), access: access) { task in
            open(task.sessionId, title: task.displayTitle)
        }
        .environment(store)
        .sheet(isPresented: Binding(get: { editingBot != nil }, set: { if !$0 { editingBot = nil } })) {
            let row = store.bots.first { $0.sessionId == bot.sessionId }
            EditBotSheet(title: title, avatar: row?.avatar ?? agent?.avatar ?? "", background: row?.avatarBackground ?? agent?.avatarBackground,
                         instructions: row?.instructions, pickableFaces: { await store.pickableFaces() },
                         uploadPhoto: { try await store.uploadBotPhoto(bot.sessionId, image: $0) }) { name, face, text in
                try await store.saveBot(bot.sessionId, title: name, face: face, instructions: text)
            }
        }
    }

    /// Opens a Task over this chat, so Back returns here.
    private func open(_ task: String, title: String) {
        shownBot = nil
        openTask(task, title)
    }

    private var liveVoicePartition: (visible: [ChannelPost], deferredCount: Int) {
        LiveVoiceSession.partitionPosts(
            channel.posts,
            baselineIds: liveCall?.baselinePostIds ?? [],
            callActive: liveCall?.isActive == true
        )
    }

    private var rows: [ChatRow] {
        let activeCall = liveCall?.isActive == true
        let partition = liveVoicePartition
        var items = ChannelPost.items(
            posts: partition.visible,
            events: channel.events,
            typing: activeCall ? [] : typing,
            questions: channel.questions.list + Array(channel.questions.answeredCards.values),
            cards: cards,
            submitted: channel.questions.submitted,
            fallback: activeCall ? nil : fallbackBot
        )
        if partition.deferredCount > 0 {
            items.append((id: "live-voice.transcript-held", item: .voiceTranscriptHeld))
        }
        return items.map { row in
            if case .question(let q) = row.item, channel.questions.answeredCards[q.request.id] != nil {
                return ChatRow.channel(id: "resolved." + q.id, item: row.item)
            }
            return ChatRow.channel(id: row.id, item: row.item)
        }
    }

    /// Compact fallback indicator when this 1:1 Bot's main Task or a sub-Task runs
    /// and the chat renders no other in-progress indicator.
    private var fallbackBot: ChannelAgent? {
        guard channel.loaded, channel.loadError == nil, let botId = channel.botId else { return nil }
        let team = channel.teamId
        let botRow = store.botsById[botId] ?? store.historyById[botId]
        let botObs = store.observations.value(team: team, session: botId)
        let descendants = BotChatFallback.descendants(of: botId, in: store.conversations)
        let show = BotChatFallback.shouldShow(
            botId: botId,
            channelId: channel.channelId,
            botRow: botRow,
            botObservation: botObs,
            botPresenceState: botPresenceState,
            descendants: descendants,
            observationOf: { store.observations.value(team: $0.teamId ?? team, session: $0.sessionId) },
            indicatorOf: { store.indicator(for: $0, team: $0.teamId ?? team) },
            hasLiveTyping: !typing.isEmpty || !inTurn.isEmpty,
            hasBottomRunningTaskCard: BotChatFallback.hasBottomRunningTaskCard(posts: channel.posts, entities: channel.entities),
            isWaking: channel.wakingPostId != nil || channel.wakeFailed
        )
        guard show else { return nil }
        if let listed = channel.agents.first(where: { $0.sessionId == botId }) { return listed }
        return ChannelAgent(sessionId: botId, title: botRow?.displayTitle ?? channel.title, ownerId: "",
                            provider: botRow?.agentRuntime, avatar: botRow?.avatar, avatarBackground: botRow?.avatarBackground)
    }

    /// What the Bot made in its own conversation, which its posts here never carry (#5272).
    /// Only for a viewer who may open that conversation, as the Task entry is.
    private var cards: [(at: Date, card: ToolCard)] {
        guard canOpenTask, let botSession else { return [] }
        return botSession.messages.flatMap { message in
            message.parts.compactMap { part -> (at: Date, card: ToolCard)? in
                guard case .tool(let tool) = part, let card = ToolCard(tool) else { return nil }
                let at = tool.completedAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? message.createdAt ?? .distantPast
                return (at, card)
            }
        }
    }

    /// The chat's agents in a turn that answers this chat, as far as this device
    /// has seen their runtimes, or as the chat's listing says for an agent whose
    /// runtime it cannot read. A turn about anything else, such as a direct
    /// message in the agent's own conversation, shows no line here.
    /// Mostly seen from the conversation list's poll, not this chat's, so it only
    /// takes effect (`typing`) after a read of the chat that started later. An
    /// agent posts before its turn ends, so its reply and the end of its dots
    /// arrive in the same update, never the dots' end first. A post during the
    /// turn shows above the line: the agent is still working. A turn held on a
    /// question or a tool approval shows none: its card answers it.
    private var inTurn: [ChannelAgent] {
        channel.agents.filter {
            $0.working(in: channel.channelId, own: store.observations.value(team: channel.teamId, session: $0.sessionId))
        }
    }

    var body: some View {
        // Wide, the Bot's details sit beside the live chat, closed by their ✕;
        // compact, they come up as a sheet.
        HStack(spacing: 0) {
            transcript
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.chatCanvas)
            if sizeClass == .regular, let shownBot {
                Divider()
                details(of: shownBot).frame(width: 340)
            }
        }
            .sheet(isPresented: Binding(get: { sizeClass != .regular && shownBot != nil }, set: { if !$0 { shownBot = nil } })) {
                if let shownBot {
                    details(of: shownBot).presentationDetents([.large])
                }
            }
            .navigationTitle(channel.title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .keepsNavigationBar()
            #endif
            .toolbar {
                ToolbarItem(placement: .principal) { header }
                    .sharedBackgroundHidden()
                if (channel.botId != nil && canOpenTask) || desktopBot != nil {
                    ToolbarItem(placement: .topBarTrailing) { more }
                }
            }
            .onChange(of: channel.botId, initial: true) { _, bot in
                // Made before the details open: a sheet shown in the same update that
                // sets what its content reads comes up empty. `AgentStore.session`
                // owns the load in an unstructured task so view cancellation cannot
                // abort it.
                botSession = bot.map { session(of: $0, title: channel.title) }
            }
            .task(id: botPresenceState) {
                guard channel.botId != nil, botPresenceState != nil else { return }
                await store.loadRuntimes()
                await store.loadAgentDevices(metrics: false)
            }
            .modifier(liveVoiceLifecycle)
            .desktop($desktop)
            .sheet(isPresented: $membersOpen, onDismiss: {
                // One sheet at a time: a Bot tapped among the members opens once they have gone.
                if let id = memberBot { memberBot = nil; openBot(id)() }
            }) {
                // Tall enough for every row, with the chat still showing above it.
                ChannelMembersSheet(channel: channel, onLeft: onLeft, onOpenBot: { memberBot = $0 })
                    .presentationDetents([.fraction(0.85), .large])
            }
            .sheet(isPresented: Binding(get: { switchingBot != nil }, set: { if !$0 { switchingBot = nil } })) {
                RuntimePickerSheet(session: switchingBot) { runtime in
                    guard let bot = switchingBot else { return }
                    Task {
                        do { try await bot.move(to: runtime); switchingBot = nil; await store.reload() }
                        catch { switchError = error.localizedDescription }
                    }
                }
            }
            .fullScreenCover(item: $openCard) { ToolCardPanel(card: $0) }
            .sheet(item: $round, onDismiss: {
                guard let url = linkAfterAnswering else { return }
                linkAfterAnswering = nil
                open(questionLink: url)
            }) { lap in
                InboxRoundSheet(inbox: channel.questions, round: lap, inInbox: false,
                                botId: channel.questionsBotId) { linkAfterAnswering = $0 }
            }
            .opensEntity($opening, questions: channel.questions, inInbox: false,
                         onOpenTask: { open($0, title: "") }, onLink: open(questionLink:))
            .alert("Couldn't switch runtime", isPresented: Binding(
                get: { switchError != nil }, set: { if !$0 { switchError = nil } })) {
                Button("OK") { switchError = nil }
            } message: {
                Text(switchError ?? "")
            }
            .onAppear {
                Analytics.shared.screen("channel", teamID: channel.teamId)
                if draft.isEmpty { draft = ComposerDrafts.text(team: channel.teamId, session: channel.channelId, identity: store.token) }
            }
            .onChange(of: inTurn.map(\.id), initial: true) {
                guard inTurn.map(\.id) != typing.map(\.id) else { return }
                // Not the view's own task: SwiftUI can cancel those while the
                // view stays on screen (#1440), which would leave the dots stale.
                Task {
                    await channel.refresh(force: true)
                    typing = inTurn
                    liveCall?.notifyChannelChanged()
                }
            }
            .onChange(of: channel.loaded ? channel.posts.count : -1, initial: true) { showPendingPost() }
            .onChange(of: ChannelPostJump.shared.pending[channel.channelId]) { showPendingPost() }
            // The Bot posts after its turn's work, so a new post is when a new card may exist.
            .onChange(of: channel.posts.count) {
                if canOpenTask { Task { await botSession?.load() } }
                liveCall?.notifyChannelChanged()
            }
            .onChange(of: draft) { _, text in ComposerDrafts.set(text, team: channel.teamId, session: channel.channelId, identity: store.token) }
            .alert("Couldn't send the message", isPresented: Binding(
                get: { channel.sendError != nil }, set: { if !$0 { channel.sendError = nil } })) {
                Button("OK") { channel.sendError = nil }
            } message: {
                Text(channel.sendError ?? "")
            }
            .onChange(of: channel.reactions.failure) { _, failure in
                guard let failure else { return }
                channel.notice = failure
                channel.reactions.failure = nil
            }
            .overlay(alignment: .top) {
                if ReadAloud.shared.state != .idle, ReadAloud.shared.sessionId == channel.channelId {
                    ReadAloudBar(reader: ReadAloud.shared)
                } else if let notice = ReadAloud.shared.notice(in: channel.channelId) {
                    Text(notice)
                        .font(.subheadline)
                        .foregroundStyle(Theme.heading)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        .glass(in: Capsule())
                        .padding(.horizontal, 16).padding(.top, 8)
                        .accessibilityIdentifier("read-aloud.notice")
                        .task(id: notice) { try? await Task.sleep(for: .seconds(6)); ReadAloud.shared.clearNotice(notice, in: channel.channelId) }
                }
            }
            .overlay(alignment: .top) {
                if let notice = channel.notice {
                    Text(notice)
                        .font(.subheadline)
                        .foregroundStyle(Theme.heading)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        .glass(in: Capsule())
                        .padding(.horizontal, 16).padding(.top, 8)
                        .accessibilityIdentifier("channel.notice")
                        .task { try? await Task.sleep(for: .seconds(5)); channel.notice = nil }
                }
            }
            #if DEBUG
            // `-channel-send "<text>"`: a post a few seconds after opening, to see it arrive.
            .task {
                let args = CommandLine.arguments
                guard let i = args.firstIndex(of: "-channel-send"), i + 1 < args.count else { return }
                try? await Task.sleep(for: .seconds(4))
                channel.send(ComposerSubmission(text: args[i + 1], attachments: []))
            }
            #endif
    }

    private var headerFaces: [ChatFace] {
        store.channels.first(where: { $0.sessionId == channel.channelId })?.faces ?? channel.faces
    }

    /// The chat's face and name on a floating capsule: a Bot's opens its
    /// details, a group chat's lists its Bots.
    private var header: some View {
        let waiting = channel.questions.list
        return HStack(spacing: 0) {
            Button(action: openDetails) {
                HStack(spacing: 8) {
                    ChatIcon(faces: headerFaces, title: channel.title, size: 32, groupPhoto: channel.groupPhoto)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(channel.title)
                            .font(Theme.Text.label.weight(.semibold))
                            .foregroundStyle(Theme.heading)
                            .lineLimit(1)
                        if let state {
                            Text(state)
                                .font(.caption2)
                                .foregroundStyle(Theme.attention)
                                .lineLimit(1)
                        }
                    }
                }
                .padding(.leading, 6)
                .padding(.trailing, waiting.isEmpty ? 16 : 10)
                .frame(height: 44)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(channel.botId == nil && !channel.loaded)
            .accessibilityIdentifier("bot-details-entry")
            if !waiting.isEmpty {
                Divider().frame(height: 22)
                Button {
                    round = InboxRound(group: waiting)
                } label: {
                    HStack(spacing: 5) {
                        Image("home-tab-inbox").renderingMode(.template).resizable().frame(width: 18, height: 18)
                        Text("\(waiting.count)").font(Theme.Text.label.weight(.semibold))
                    }
                    .foregroundStyle(Theme.attention)
                    .padding(.horizontal, 12)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Pending cards: \(waiting.count)")
                .accessibilityIdentifier("chat.pending")
            }
        }
        .background { Color.clear.glass(interactive: true, in: Capsule()) }
    }

    /// The Bot's Task, where its runtime and model are switched, and its desktop.
    private var more: some View {
        Menu {
            if let bot = channel.botId, canOpenTask {
                Button { open(bot, title: channel.title) } label: { Label("Task", image: "lucide-clipboard-list") }
            }
            if let bot = desktopBot {
                Button {
                    desktop = DesktopSession(teamId: channel.teamId, sessionId: bot, token: store.token)
                } label: { Label("Desktop", image: "lucide-monitor") }
            }
        } label: {
            Label("More", image: "lucide-ellipsis")
        }
        .accessibilityIdentifier("chat.more")
    }

    @ViewBuilder
    private var placeholder: some View {
        if !channel.loaded {
            ProgressView().tint(Theme.muted)
        } else if let error = channel.loadError {
            ContentUnavailableView("Couldn't load this chat", image: "lucide-message-circle-warning", description: Text(error))
        } else if rows.isEmpty {
            // Only a truly empty chat: a Bot already typing, an event or a question has started it.
            VStack(alignment: .leading, spacing: 12) {
                ChatIcon(faces: channel.faces, title: channel.title, size: 44)
                Text(channel.title).font(.title3.weight(.semibold)).foregroundStyle(Theme.heading)
                // A Bot's own chat introduces the Bot, in Desktop's words.
                Group {
                    if channel.botId != nil {
                        Text("This is where you and \(channel.title) get things done. Talk about what you want help with, and shape how you work together.")
                        Text("You can start by telling \(channel.title) what you would like to do.")
                        // The Bot's earlier work is in its Task, not in this chat.
                        if let bot = channel.botId, canOpenTask,
                           store.bots.first(where: { $0.sessionId == bot })?.messageCount ?? 0 > 0 {
                            Button { open(bot, title: channel.title) } label: {
                                HStack(spacing: 8) {
                                    Label("See earlier messages with \(channel.title)", image: "lucide-clipboard-list")
                                    Spacer(minLength: 8)
                                    LucideIcon(systemName: "chevron.right")
                                }
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("chat.empty.history")
                        }
                    } else {
                        Text("Everyone here sees each message and decides for themselves whether to reply, as in any group chat.")
                    }
                }
                .font(Theme.Text.secondary)
                .foregroundStyle(Theme.body)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat.empty")
            .padding(24)
            // Centered, as the other placeholders: the list runs under the navigation bar.
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }

    private var canShowLiveCall: Bool {
        channel.botId != nil && !channel.readOnly && voiceUsage?.available == true
    }

    private var liveCallDisabledReason: String? {
        guard canShowLiveCall else { return nil }
        if pausedBox != nil || botPresenceState == "offline" {
            return String(localized: "\(channel.title) is offline")
        }
        return nil
    }

    private func startLiveCall() {
        guard liveCall == nil, canShowLiveCall, liveCallDisabledReason == nil, let botId = channel.botId else { return }
        liveCallNotice = nil
        if voiceUsage?.subscribed == false {
            liveCallNeedsSubscription = true
            return
        }
        let session = LiveVoiceSession(
            token: store.token,
            teamId: channel.teamId,
            channel: channel,
            store: store,
            botId: botId
        )
        liveCall = session
        // The call takes the audio session; a reply read aloud stops first.
        ReadAloud.shared.stop()
        session.start(precheckedSubscribed: voiceUsage?.subscribed)
    }

    private var liveVoiceLifecycle: LiveVoiceLifecycleModifier {
        LiveVoiceLifecycleModifier(
            teamId: channel.teamId,
            channelId: channel.channelId,
            botId: channel.botId,
            token: store.token,
            questionsCount: channel.questions.list.count,
            scenePhase: scenePhase,
            voiceUsage: $voiceUsage,
            liveCall: $liveCall,
            liveCallNotice: $liveCallNotice,
            liveCallNeedsSubscription: $liveCallNeedsSubscription,
            onCallEnded: {
                Task { await channel.refresh(force: true) }
            }
        )
    }

    private var composer: some View {
        let activeCall = liveCall?.isActive == true
        return VStack(spacing: 6) {
            if activeCall, let liveCall {
                LiveVoiceCallBar(session: liveCall, faces: headerFaces)
                    .transition(.opacity)
            } else {
                idleComposer
            }
        }
        .animation(.snappy(duration: 0.25), value: activeCall)
    }

    @ViewBuilder
    private var idleComposer: some View {
        if let liveCallNotice {
            LiveVoiceNoticeBar(reason: liveCallNotice) {
                self.liveCallNotice = nil
            }
            .transition(.opacity)
        }
        if pausedBox == nil, channel.wakingPostId == nil, !channel.wakeFailed,
           channel.botId == nil || !owns(channel.botId) || store.agentDevicesLoaded || store.agentDevicesError,
           let away = BotPresence.offlineStrip(channel.agents, botId: channel.botId) {
            HintRow(text: away,
                    onSwitchRuntime: owns(channel.botId) && botSession != nil ? { switchingBot = botSession } : nil)
                .padding(.horizontal, 16)
        }
        if let reply = channel.replying { ReplyChip(reply: reply) { channel.replying = nil } }
        ChatComposerBar(
            text: $draft,
            canSend: channel.loaded && !channel.readOnly && channel.wakingPostId == nil && !channel.wakeFailed,
            editRequest: $channel.unsent,
            // `@` offers the chat's other people, then its own agents, both by name, then the viewer's other Bots and tasks, as their links.
            mentions: MentionSource(
                teamId: channel.teamId,
                people: mentionable,
                sessions: SessionMention.offered(channel.agents,
                                                 then: store.mentionableSessions(teamId: channel.teamId, excluding: channel.botId),
                                                 excluding: channel.botId),
                chatAgentIds: Set(channel.agents.map(\.sessionId)),
                refresh: {
                    async let sessions: Void = store.loadMentionableSessions(teamId: channel.teamId)
                    let people = try? await listMentionable()
                    // Focusing the composer cancels the read before it and starts another, which lists them.
                    guard !Task.isCancelled else { return }
                    // A failed read keeps who was listed, and never holds back the Bots.
                    mentionable = people ?? mentionable ?? []
                    await sessions
                }
            ),
            voiceTeamId: channel.teamId,
            recipient: channel.title,
            focusRequest: replyFocus,
            onSend: { submission in
                let box = pausedBox != nil ? botSession?.runtimeId.map { ChannelSession.BoxWake(runtimeId: $0) } : nil
                channel.send(submission, waking: box)
            },
            onStartCall: canShowLiveCall ? { startLiveCall() } : nil,
            callDisabledReason: liveCallDisabledReason,
            controls: { EmptyView() }
        )
    }

    /// The chat's other people, for an `@`.
    private func listMentionable() async throws -> [TeamMember] {
        async let access = channel.access("GET")
        async let members = channel.teamMembers()
        return try await SessionMention.people(members, in: access.participants, excluding: channel.viewerId)
    }

    private func reply(to post: ChannelPost) {
        channel.replying = post.asReply
        replyFocus += 1
    }

    /// Scrolls to a quoted post, if it is loaded, and flashes it.
    private func show(_ reply: ChannelReply) {
        guard let id = reply.id else { return }
        if let original = channel.questions.answeredCards[id] {
            jump = TranscriptJump(rowID: "resolved.\(original.id)")
        } else { show(post: id) }
    }

    /// Opened from a wake-up's line or an Inbox mention: once the chat has loaded, it goes to the
    /// post that named, reading further back for an older one. A post that is gone leaves it at its latest post.
    private func showPendingPost() {
        guard channel.loaded, let id = ChannelPostJump.shared.pending[channel.channelId] else { return }
        if channel.posts.contains(where: { $0.id == id }) {
            open(at: id)
        } else if readingBackTo != id {
            readingBackTo = id
            Task {
                await channel.loadBack(to: id)
                readingBackTo = nil
                guard ChannelPostJump.shared.pending[channel.channelId] == id else { return showPendingPost() }
                if channel.posts.contains(where: { $0.id == id }) { open(at: id) } else {
                    ChannelPostJump.shared.pending[channel.channelId] = nil
                }
            }
        }
    }

    private func open(at id: String) {
        #if os(iOS)
        ChannelPostJump.shared.arrive(in: channel.channelId)
        #else
        ChannelPostJump.shared.pending[channel.channelId] = nil
        #endif
        show(post: id, animated: false)
    }

    #if os(iOS)
    /// Told once the newest post is on screen, while the chat waits for that to be read. Nil until the
    /// chat is at its message: the end it opened at does not count.
    private var reachedEnd: (() -> Void)? {
        let id = channel.channelId
        return ChannelPostJump.shared.hasArrived(in: id) && jump != nil ? { ChannelPostJump.shared.reachEnd(of: id) } : nil
    }
    #endif

    private func show(post id: String, animated: Bool = true) {
        guard channel.posts.contains(where: { $0.id == id }) else { return }
        jump = TranscriptJump(rowID: "post.\(id)", animated: animated)
        flashed = id
        Task {
            try? await Task.sleep(for: .milliseconds(900))
            if flashed == id { flashed = nil }
        }
    }

    @ViewBuilder
    private var transcript: some View {
        #if os(iOS)
        TranscriptList(rows: channel.loaded && channel.loadError == nil ? rows : [], submittedRowID: channel.lastSubmittedRowID,
                       sessionID: channel.channelId,
                       composer: AnyView(onboardingComposer.environment(store).readableWidth()), placeholder: AnyView(placeholder),
                       animatesArrivals: channel.animatesArrivals, softTopEdge: true, jump: jump, onEnd: reachedEnd, swipeAction: replyAction,
                       topInset: ReadAloud.shared.capsuleInset(in: channel.channelId)) { row in
            AnyView(rowView(row)
                .padding(.horizontal, 16)
                .padding(.bottom, channel.botId == nil ? 12 : 16)
                .readableWidth())
        }
        .ignoresSafeArea(.all, edges: .bottom)
        .ignoresSafeArea(.container, edges: .top)
        #else
        ScrollView {
            LazyVStack(spacing: 12) { ForEach(rows) { rowView($0) } }.padding(16)
        }
        .defaultScrollAnchor(.bottom)
        .safeAreaInset(edge: .bottom) { composer }
        #endif
    }

    #if os(iOS)
    private var onboardingComposer: some View {
        VStack(spacing: 0) {
            if let target = onboardingTarget, !target.onboardingConnectorKeys.isEmpty, channel.loaded, channel.loadError == nil {
                OnboardingConnectorActions(target: target, channel: channel)
            }
            composer
        }
    }
    #endif

    /// Swiping a post right replies to it, where the viewer can post.
    private func replyAction(_ row: ChatRow) -> (() -> Void)? {
        guard case .channel(_, .post(let post, _)) = row, !channel.readOnly, !post.sending else { return nil }
        return { reply(to: post) }
    }

    @ViewBuilder
    private func rowView(_ row: ChatRow) -> some View {
        if case .channel(_, let item) = row {
            switch item {
            case .time(let date):
                TimestampLabel(date: date)
            case .post(let post, let first):
                VStack(spacing: 6) {
                    if channel.wakingPostId == post.id || (channel.wakeFailed && channel.lastSubmittedRowID == "post.\(post.id)") {
                        HStack(spacing: 8) {
                            if channel.wakeFailed {
                                Text("Couldn’t wake the computer.")
                                Button("Retry") { channel.retryBoxWake() }
                            } else {
                                ProgressView().controlSize(.small)
                                Text("Starting computer…")
                            }
                        }
                        .font(Theme.Text.caption)
                        .foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    // A Bot's 1:1 chat names nobody: the header already says who answers.
                    ChannelPostRow(post: post, first: first && post.senderId != channel.botId, mine: post.isMine(viewerId: channel.viewerId),
                                   upload: channel.sendingUploads[post.id], channel: channel,
                                   onLink: open(link:),
                                   onOpenCard: { openCard = $0 },
                                   onOpenBot: post.isAgent ? openBot(post.senderId) : nil,
                                   flashed: flashed == post.id,
                                   onReply: channel.readOnly || post.sending ? nil : { reply(to: post) },
                                   onQuote: show)
                }
            case .paused(let text):
                PausedLine(text: text)
            case .answeredInInbox(let post):
                let mine = post.isMine(viewerId: channel.viewerId)
                HStack(spacing: 4) {
                    LucideIcon("inbox", size: 10)
                    Text("Answered in Inbox")
                }
                .font(.caption2)
                .foregroundStyle(Theme.faint)
                .padding(.horizontal, 4)
                .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
                // Tucked under the answer it follows, inside that row's bottom spacing.
                .padding(.top, -8)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("channel.answeredInInbox")
            case .record(let text):
                Text(text)
                    .font(Theme.Text.caption)
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .accessibilityIdentifier("channel.decisionRecord")
            case .typing(let agents, let fallback):
                TypingRow(agents: agents, teamId: channel.teamId, fallback: fallback)
            case .card(let card):
                ToolCardView(card: card) { openCard = card }
            case .voiceTranscriptHeld:
                VoiceTranscriptHeldLine()
            case .question(let question):
                if channel.questions.answeredCards[question.request.id] != nil {
                    Text(AgentConversation.DecisionQuestion(question: question.request.question).asked.title)
                        .font(.system(size: 17))
                        .padding(.horizontal, 14).padding(.vertical, 9)
                        .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 18))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("chat.answeredQuestion")
                } else {
                    Button {
                        round = InboxRound(only: question)
                    } label: {
                        HStack(spacing: 10) {
                            Text(AgentConversation.DecisionQuestion(question: question.request.question).asked.title)
                                .font(.system(size: 17))
                                .foregroundStyle(Theme.heading)
                                .multilineTextAlignment(.leading)
                            Image("home-tab-inbox").renderingMode(.template).resizable().frame(width: 16, height: 16).accessibilityHidden(true)
                        }
                        .foregroundStyle(Theme.attention)
                        .padding(.horizontal, 14).padding(.vertical, 9)
                        .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 18))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Open decision")
                    .accessibilityIdentifier("chat.decision")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if let failure = channel.questions.failures[question.id] {
                        Text(verbatim: failure).font(.footnote).foregroundStyle(.red)
                    }
                }
            case .submitted(let answer):
                SubmittedLine(answer: answer)
            }
        }
    }

    /// Nuphos pages open in the app, as a conversation's links do; anything else leaves.
    /// An object a post names opens where it lives, once read and only if the viewer may see it.
    private func open(link url: URL) {
        if let ref = EntityRef(url: url) {
            guard let entity = channel.entities[ref], entity.opens else { return }
            if entity.kind == .thread { open(entity.id, title: entity.title) } else { opening = .read(entity) }
            return
        }
        if !PushNotifications.shared.open(url) { openURL(url) }
    }

    /// A question may name an object no post does, so it is read first.
    private func open(questionLink url: URL) {
        if let ref = EntityRef(url: url) { opening.follow(ref) } else { open(link: url) }
    }
}

/// A row to bring into view, once per request.
struct TranscriptJump: Equatable {
    let rowID: String
    /// Scrolls to the middle from where the reader is; false opens the transcript there.
    var animated = true
    var nonce = UUID()
}

/// A chat's icon: the one other member's face, or up to three members
/// clustered as in the design system. A chat with nobody else shows its
/// title's initials.
struct ChatIcon: View {
    /// Where a group's faces sit in a 36pt box, whoever spoke last largest:
    /// left, top and size.
    static let cluster: [(x: CGFloat, y: CGFloat, size: CGFloat)] = [(0, 0, 24), (18, 12, 18), (5, 22, 14)]

    let faces: [ChatFace]
    let title: String
    var size: CGFloat = 22
    /// A group's own photo, shown in place of its faces.
    var groupPhoto: String? = nil

    /// Each photo decoded once: a list row's body runs again as it scrolls.
    private static let photos = NSCache<NSString, UIImage>()

    static func photo(_ groupPhoto: String?) -> UIImage? {
        guard let groupPhoto else { return nil }
        if let image = photos.object(forKey: groupPhoto as NSString) { return image }
        guard let data = GroupPhoto.data(groupPhoto), let image = UIImage(data: data) else { return nil }
        photos.setObject(image, forKey: groupPhoto as NSString)
        return image
    }

    var body: some View {
        Group {
            if let photo = Self.photo(groupPhoto) {
                Image(uiImage: photo)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size, height: size)
                    .clipShape(Circle())
            } else if faces.count >= 2 {
                let scale = size / 36
                ZStack(alignment: .topLeading) {
                    ForEach(Array(faces.prefix(Self.cluster.count).enumerated()), id: \.element.id) { index, member in
                        let slot = Self.cluster[index]
                        // Each face is ringed by whatever lies behind the icon: its ring
                        // cuts the faces beneath it out rather than painting a color.
                        Circle()
                            .frame(width: (slot.size + 4) * scale, height: (slot.size + 4) * scale)
                            .offset(x: (slot.x - 2) * scale, y: (slot.y - 2) * scale)
                            .blendMode(.destinationOut)
                        face(member, size: slot.size * scale, showBadge: false)
                            .background(Theme.sunken, in: Circle())
                            .clipShape(Circle())
                            .offset(x: slot.x * scale, y: slot.y * scale)
                    }
                }
                .frame(width: size, height: size, alignment: .topLeading)
                .compositingGroup()
            } else if let only = faces.first {
                face(only, size: size)
            } else {
                person(id: "", name: title, avatarURL: nil, size: size)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func face(_ face: ChatFace, size: CGFloat, showBadge: Bool = true) -> some View {
        if let agent = face.agent {
            AgentAvatar(
                agentId: face.id,
                runtime: agent.provider,
                size: size,
                showBadge: showBadge,
                avatarBackground: agent.avatarBackground
            )
        } else {
            person(id: face.id, name: face.name, avatarURL: face.avatarURL, size: size)
        }
    }

    private func person(id: String, name: String, avatarURL: String?, size: CGFloat) -> some View {
        AvatarView(user: NuphosUser(id: id, email: "", name: name, username: "", avatarURL: avatarURL ?? ""), size: size)
    }
}

/// One post: yours on the right, everyone else's on the left under their
/// avatar and name, shown once per run. A person's files show above their
/// words and an agent's below, as in a conversation.
private struct ChannelPostRow: View {
    @Environment(AgentStore.self) private var store
    let post: ChannelPost
    let first: Bool
    let mine: Bool
    /// A post still on its way: its files from the device, and how far they have uploaded.
    let upload: ChannelSession.SendingUpload?
    /// The chat: its file groups read so far, and fresh links for them. Read
    /// here, not passed in, so a group read after the row was drawn shows.
    let channel: ChannelSession
    let onLink: (URL) -> Void
    let onOpenCard: (ToolCard) -> Void
    /// The sender's face and name open its details: one of your Bots.
    let onOpenBot: (() -> Void)?
    /// Briefly highlighted: a quote of it was tapped.
    var flashed = false
    /// The long-press menu and VoiceOver reply with it; nil where the viewer cannot post.
    var onReply: (() -> Void)?
    var onQuote: (ChannelReply) -> Void = { _ in }

    @State private var selectionRequest = 0
    @State private var pickingReaction = false
    @State private var thumbnails: [AttachmentRefs.Ref: AttachmentImage] = [:]
    /// The tapped chip's file, until the card above the text opens it.
    @State private var openingRef: AttachmentRefs.Ref?

    private static let avatar: CGFloat = 20

    /// Anyone who may post here reacts to any post the chat has stored.
    private var canReact: Bool { channel.reactions.viewer != nil && !post.sending }

    /// The groups' files when the chat has read them all; else the card reads them.
    private func read(_ groupIds: [String]) -> [TransferDownloadGroup.File]? {
        let groups = groupIds.compactMap { channel.files[$0] }
        return groups.count == groupIds.count ? groups.flatMap { $0 } : nil
    }

    /// The objects the post's text links to, as read so far; nil when it links none.
    private var chips: [EntityRef: ResolvedEntity]? {
        let linked = EntityRef.linked(in: post.text)
        guard !linked.isEmpty else { return nil }
        return Dictionary(uniqueKeysWithValues: linked.compactMap { ref in channel.entities[ref].map { (ref, $0) } })
    }

    /// Files the post's text cites show where it cites them, not again below it.
    private var downloads: [String] {
        post.downloads.filter { !MarkdownImages.cites(post.text, groupId: $0) }
    }

    var body: some View {
        // Read here, not in the menu, so the row redraws and its menu offers
        // Stop reading while this post is read.
        let reading = reader.isReading(post.id)
        HStack(spacing: 0) {
            if mine, !hasTable { Spacer(minLength: 48) }
            VStack(alignment: mine ? .trailing : .leading, spacing: 4) {
                VStack(alignment: mine ? .trailing : .leading, spacing: 4) {
                    if first, !mine { header }
                    if !post.uploads.isEmpty {
                        TransferCard(groupIds: post.uploads.map(\.groupId), fromUser: mine,
                                     names: post.uploads.flatMap { $0.files.map(\.fileName) },
                                     files: read(post.uploads.map(\.groupId)), resolve: channel.transferGroup)
                            .referencing(AttachmentReferences(refs: attachments, groups: 0..<post.uploads.count,
                                                              referenced: attachments.referenced(in: post.text),
                                                              opening: $openingRef) { thumbnails[$0] = $1 },
                                         sizes: post.uploads.reduce(into: [:]) { $0.merge($1.sizes) { first, _ in first } })
                    }
                    if let upload { localAttachments(upload.attachments) }
                    if !post.text.isEmpty || post.replyTo != nil { message }
                    if let upload { UploadProgressBar(progress: upload.progress) }
                    if !downloads.isEmpty {
                        TransferCard(groupIds: downloads, fromUser: false, files: read(downloads), resolve: channel.transferGroup)
                    }
                    ForEach(post.artifacts) { card in
                        ToolCardView(card: card) { onOpenCard(card) }
                    }
                    if !post.refs.isEmpty {
                        EntityTray(refs: post.refs, entities: channel.entities) { onLink($0.ref.url) }
                            .padding(.top, 4)
                    }
                }
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 18, style: .continuous))
                .contextMenu {
                    if let onReply {
                        DesignButton("Reply", image: "lucide-undo-2", action: onReply)
                    }
                    if canReact {
                        DesignButton("Add reaction", image: "lucide-smile-plus") { pickingReaction = true }
                    }
                    if canReadAloud {
                        if reading {
                            DesignButton("Stop reading", image: "lucide-square") { reader.stop() }
                        } else {
                            DesignButton("Read aloud", image: "lucide-volume-2") { readAloud() }
                        }
                    }
                    #if canImport(UIKit)
                    if !post.text.isEmpty {
                        DesignButton("Select Text", image: "lucide-text-cursor") { selectionRequest += 1 }
                        DesignButton("Copy", image: "lucide-copy") { UIPasteboard.general.string = post.text }
                    }
                    #endif
                }
                MessageReactionsView(reactions: channel.reactions, messageId: post.id, server: post.reactions, trailing: mine,
                                     onAdd: canReact ? { pickingReaction = true } : nil)
            }
            if !mine, !hasTable { Spacer(minLength: 48) }
        }
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        .sheet(isPresented: $pickingReaction) {
            ReactionPicker { emoji in Task { await channel.reactions.pick(emoji, on: post.id, server: post.reactions) } }
        }
        .accessibilityElement(children: .contain)
        .accessibilityActions {
            if let onReply { Button("Reply", action: onReply) }
            if canReact { Button("Add reaction") { pickingReaction = true } }
            if canReadAloud { Button(reading ? "Stop reading" : "Read aloud") { toggleReadAloud() } }
            if !post.text.isEmpty { Button("Select Text") { selectionRequest += 1 } }
        }
    }

    private var reader: ReadAloud { ReadAloud.shared }

    /// A Bot's stored post can be read aloud with the device's voice, from its
    /// long-press menu (#6007).
    private var canReadAloud: Bool { post.isAgent && !post.sending && !post.text.isEmpty }

    private func readAloud() {
        reader.read(SessionMention.named(post.text) { store.title(ofSession: $0) }, messageId: post.id, sessionId: channel.channelId)
    }

    private func toggleReadAloud() {
        reader.isReading(post.id) ? reader.stop() : readAloud()
    }

    /// The post this one answers, at the top of its bubble; tapping it goes there.
    private func quote(_ reply: ChannelReply) -> some View {
        Button { onQuote(reply) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(reply.authorName).fontWeight(.medium).foregroundStyle(mine && !flashed ? Theme.onSentBubble : Theme.body)
                Text(reply.text).foregroundStyle(mine && !flashed ? Theme.onSentBubble.opacity(0.85) : Theme.muted)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
            .font(Theme.Text.caption)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .frame(maxWidth: 240, alignment: .leading)
            .background(mine && !flashed ? Theme.onSentBubble.opacity(0.14) : Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, -4)
        .accessibilityLabel("Replying to \(reply.authorName): \(reply.text)")
        .accessibilityIdentifier("channel.quote")
    }

    @ViewBuilder
    private var header: some View {
        if let onOpenBot {
            Button(action: onOpenBot) { sender }.buttonStyle(.plain).accessibilityIdentifier("channel.sender.\(post.senderId)")
        } else {
            sender
        }
    }

    private var sender: some View {
        HStack(spacing: 6) {
            if post.isAgent {
                AgentAvatar(agentId: post.senderId, runtime: post.runtime, size: Self.avatar)
            } else {
                AvatarView(user: NuphosUser(id: post.senderId, email: "", name: post.name, username: "",
                                            avatarURL: post.avatar?.absoluteString ?? ""), size: Self.avatar)
            }
            Text(post.name).font(Theme.Text.caption.weight(.medium)).foregroundStyle(Theme.body).lineLimit(1)
            if post.isAgent {
                Text("Bot")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(Theme.muted)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1)
                    .background(Theme.bubble, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
            }
        }
        .padding(.horizontal, 4)
    }

    private var attachments: AttachmentRefs {
        AttachmentRefs(groups: post.uploads.map { $0.files.map(\.fileName) })
    }

    /// The words as shown, split around tables.
    private var blocks: [MarkdownTables.Block] {
        MarkdownTables.blocks(of: SessionMention.named(post.text) { store.title(ofSession: $0) })
    }

    private var hasTable: Bool {
        post.text.contains("|") && blocks.contains { if case .table = $0 { return true }; return false }
    }

    /// The message's bubble. A table leaves it and takes the whole reading
    /// width, with the words before and after it in bubbles of their own.
    @ViewBuilder
    private var message: some View {
        if hasTable {
            let blocks = blocks
            let firstText = blocks.firstIndex { if case .text = $0 { return true }; return false }
            VStack(alignment: mine ? .trailing : .leading, spacing: 6) {
                if let reply = post.replyTo, firstText != 0 { inset(bubble(reply: reply, text: nil)) }
                ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                    switch block {
                    case .text(let text):
                        inset(bubble(reply: index == 0 ? post.replyTo : nil, text: text,
                                     selectionRequest: index == firstText ? selectionRequest : 0))
                    case .table(let text):
                        markdown(text, theme: AssistantMarkdown.theme)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        } else {
            bubble(reply: post.replyTo,
                   text: post.text.isEmpty ? nil : SessionMention.named(post.text) { store.title(ofSession: $0) },
                   selectionRequest: selectionRequest)
        }
    }

    /// Keeps a bubble off the far edge where the row gives up its margin to a table.
    private func inset(_ bubble: some View) -> some View {
        bubble.padding(mine ? .leading : .trailing, 48)
    }

    private func markdown(_ text: String, theme: MarkdownTheme, selectionRequest: Int = 0) -> some View {
        AssistantMarkdown(text: text, theme: theme, keepsLineBreaks: true, selectionRequest: selectionRequest, onLink: { url in
            if AttachmentRefs.Ref(url: url) != nil { openingRef = AttachmentRefs.Ref(url: url) } else { onLink(url) }
        }, resolveTransfer: channel.transferGroup, chips: chips, attachments: post.uploads.isEmpty ? nil : attachments, thumbnails: thumbnails)
    }

    private func bubble(reply: ChannelReply?, text: String?, selectionRequest: Int = 0) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let reply { quote(reply) }
            if let text {
                markdown(text, theme: mine && !flashed ? AssistantMarkdown.sentBubbleTheme : AssistantMarkdown.bubbleTheme,
                         selectionRequest: selectionRequest)
            }
        }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(flashed ? Theme.brand.opacity(0.3) : mine ? Theme.sentBubble : Theme.sunken,
                        in: UnevenRoundedRectangle(cornerRadii: .init(
                            topLeading: !mine && first ? 6 : 18, bottomLeading: 18,
                            bottomTrailing: 18, topTrailing: mine && first ? 6 : 18), style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("channel.bubble")
    }

    /// The photos and files of a post still on its way, from the device.
    private func localAttachments(_ attachments: [ComposerAttachment]) -> some View {
        HStack(spacing: 6) {
            ForEach(attachments.prefix(4)) { attachment in
                AttachmentPreview(attachment: attachment)
                    .frame(width: 84, height: 84)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
    }
}

/// The loop guard stopped agents answering agents: a line on the timeline.
private struct PausedLine: View {
    let text: String

    var body: some View {
        HStack(spacing: 6) {
            LucideIcon("pause").font(.system(size: 9)).foregroundStyle(Theme.warning)
            Text(text).font(Theme.Text.caption).foregroundStyle(Theme.body)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .overlay(Capsule().strokeBorder(Theme.hairline))
        .frame(maxWidth: .infinity)
    }
}

/// Quiet single-line notice shown while live voice call messages wait until the call ends.
private struct VoiceTranscriptHeldLine: View {
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "waveform")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(Theme.muted)
                .accessibilityHidden(true)
            Text("Voice call transcript will appear when the call ends")
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .overlay(Capsule().strokeBorder(Theme.hairline))
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("live-voice.transcript-held")
    }
}

/// One line under the chat while its agents work, as on Desktop (#5500): their
/// faces, and — when one works alone — what it is doing in its own words, on
/// the shimmering line a conversation's turn uses. Several at once are named
/// instead: one step cannot speak for all of them.
private struct TypingRow: View {
    let agents: [ChannelAgent]
    let teamId: String
    var fallback = false
    @Environment(AgentStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false
    /// The last words and whose they were, so a step that describes nothing
    /// leaves them standing. A crew that changed is another speaker.
    @State private var heldCrew = ""
    @State private var heldWords = ""

    /// What the line says while several agents work at once: who they are.
    static func crowd(_ names: [String]) -> String {
        guard names.count > 1 else { return "" }
        let first = names[0], second = names[1], rest = names.count - 2
        if rest == 0 { return String(localized: "\(first) and \(second) are working…") }
        return rest == 1
            ? String(localized: "\(first), \(second) and 1 other are working…")
            : String(localized: "\(first), \(second) and \(rest) others are working…")
    }

    private var crew: String { agents.map(\.sessionId).joined(separator: " ") }
    private var words: String {
        if agents.count > 1 { return Self.crowd(agents.map(\.title)) }
        let observation = agents.first.flatMap { store.observations.value(team: teamId, session: $0.sessionId) }
        return RuntimeObservation.heldWords(previous: crew == heldCrew ? heldWords : "", observation, open: agents.count == 1)
    }
    private func face(_ agent: ChannelAgent) -> ChatFace {
        let runtime = agent.provider ?? store.conversations.first { $0.sessionId == agent.sessionId }?.agentRuntime
        return ChatFace(id: agent.sessionId, name: agent.title, avatarURL: nil,
                        agent: .init(avatar: agent.avatar, avatarBackground: agent.avatarBackground, provider: runtime))
    }

    var body: some View {
        let words = fallback ? "" : words
        let line = words.isEmpty ? String(localized: "Thinking…") : words
        HStack(spacing: 10) {
            ChatIcon(faces: agents.map(face), title: agents.first?.title ?? "", size: 28)
            // Until the agent says what it is at, the line says it is thinking.
            ActivityRow(text: line)
                .lineLimit(1)
        }
        .scaleEffect(shown || reduceMotion ? 1 : 0.8, anchor: .bottomLeading)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Named for who is at work rather than for the step, which changes every few seconds.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(agents.count == 1 ? String(localized: "\(agents[0].title) is thinking") : words)
        // The step itself stays readable on request, never announced as it changes.
        .accessibilityValue(agents.count == 1 ? line : "")
        .accessibilityIdentifier("channel.workLine")
        .onAppear { withAnimation(.spring(duration: 0.3, bounce: 0.25)) { shown = true } }
        .onChange(of: [crew, words], initial: true) { heldCrew = crew; heldWords = words }
    }
}

/// Three dots that brighten in a continuous wave, every frame. Read from the
/// clock, so a row drawn again picks the wave up where it is.
struct TypingDots: View {
    var size: CGFloat = 7
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { context in
            let time = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: size * 5 / 7) {
                ForEach(0..<3) { index in
                    // 0 to 1 and back, each dot a sixth of the 1.2 s cycle after the last.
                    let level = reduceMotion ? 0.5 : max(0, sin(2 * .pi * (time / 1.2 - Double(index) / 6)))
                    Circle()
                        .fill(Theme.muted)
                        .frame(width: size, height: size)
                        .opacity(0.35 + 0.65 * level)
                        .scaleEffect(0.85 + 0.15 * level)
                }
            }
        }
    }
}

/// What the next message answers, above the composer: who, then the quote on up
/// to two lines, as the sent reply will show it; × cancels.
struct ReplyChip: View {
    let reply: ChannelReply
    let onCancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            LucideIcon("undo-2").font(.system(size: 12)).foregroundStyle(Theme.muted)
            VStack(alignment: .leading, spacing: 2) {
                Text("Replying to \(reply.authorName)").foregroundStyle(Theme.body).fontWeight(.medium)
                    .lineLimit(1)
                Text(reply.text).foregroundStyle(Theme.muted)
                    .lineLimit(2)
                    .accessibilityIdentifier("channel.replyChip.text")
            }
            .font(Theme.Text.caption)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onCancel) {
                LucideIcon("circle-x").font(.system(size: 17)).foregroundStyle(Theme.muted)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel reply")
        }
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 16)
    }
}


/// Keeps `ChannelView.body` light for the SwiftUI type-checker while managing live voice
/// usage lookups, background/disappear cleanup, and paywall presentation.
private struct LiveVoiceLifecycleModifier: ViewModifier {
    let teamId: String
    let channelId: String
    let botId: String?
    let token: String
    let questionsCount: Int
    let scenePhase: ScenePhase
    @Binding var voiceUsage: LiveVoiceUsage?
    @Binding var liveCall: LiveVoiceSession?
    @Binding var liveCallNotice: LiveVoiceSession.EndReason?
    @Binding var liveCallNeedsSubscription: Bool
    let onCallEnded: () -> Void

    func body(content: Content) -> some View {
        content
            // Not `.task(id:)`: NavigationSplitView can cancel a view's task when switching chats (#1440).
            // Asked again when the app comes back: the last answer may have failed or be out of date.
            .onChange(of: "\(teamId)|\(channelId)|\(botId ?? "")|\(scenePhase == .background)", initial: true) { _, _ in
                guard botId != nil, scenePhase != .background else { return }
                let currentTeam = teamId
                Task {
                    if let usage = try? await LiveVoiceAPI.usage(token: token, teamId: currentTeam) {
                        voiceUsage = usage
                    }
                }
            }
            .onChange(of: teamId) { _, _ in
                voiceUsage = nil
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background { liveCall?.end(reason: .user) }
            }
            .onChange(of: channelId) { old, _ in
                ReadAloud.shared.stop(inSession: old)
                liveCall?.end(reason: .user)
                liveCall = nil
                liveCallNotice = nil
            }
            .onDisappear {
                liveCall?.end(reason: .user)
                // Read aloud plays only while its chat is on screen.
                ReadAloud.shared.stop(inSession: channelId)
            }
            .onChange(of: questionsCount) { _, _ in
                liveCall?.notifyChannelChanged()
            }
            .onChange(of: liveCall?.phase) { _, phase in
                guard case .ended(let reason) = phase else { return }
                liveCall = nil
                onCallEnded()
                switch reason {
                case .user:
                    break
                case .subscriptionRequired:
                    liveCallNeedsSubscription = true
                default:
                    liveCallNotice = reason
                }
            }
            .subscriptionPaywall(isPresented: $liveCallNeedsSubscription, teamId: teamId)
            .onChange(of: liveCallNeedsSubscription) { wasOpen, isOpen in
                if wasOpen, !isOpen, botId != nil {
                    Task { voiceUsage = try? await LiveVoiceAPI.usage(token: token, teamId: teamId) }
                }
            }
    }
}
