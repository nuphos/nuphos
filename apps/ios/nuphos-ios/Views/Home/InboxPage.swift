import SwiftUI

/// Compact windows present the same sheet as chat. Wide windows keep the selected detail beside the list.
/// The chats where someone @mentioned the viewer are listed above the questions.
struct InboxPage: View {
    @Environment(AgentStore.self) private var store
    let inbox: OpenQuestions?
    let mentions: ChannelMentions?
    /// As mentions write it, to find it in a message.
    let viewerName: String
    /// The question opens beside the list. The window's size class, not this column's: a split
    /// view's sidebar reports compact.
    let wide: Bool
    @State private var showWorkspaceSetup = false

    @State private var sourceOrder: [String] = []

    // Keep the remaining cards in place when the newest card of a group is answered.
    private func orderedGroups(_ inbox: OpenQuestions) -> [[BotQuestion]] {
        let positions = Dictionary(uniqueKeysWithValues: sourceOrder.enumerated().map { ($1, $0) })
        return inbox.groups.sorted {
            (positions[$0[0].sourceId] ?? Int.max) < (positions[$1[0].sourceId] ?? Int.max)
        }
    }

    @State private var round: InboxRound?
    @State private var pendingLink: URL?
    @State private var opening: OpeningEntity?
    @Environment(\.openURL) private var openURL

    private func open(_ url: URL) {
        if let ref = EntityRef(url: url) { opening.follow(ref) }
        else if !PushNotifications.shared.open(url) { openURL(url) }
    }

    private func open(task id: String) {
        if let teamId = inbox?.teamId, let url = SessionLink.url(teamId: teamId, sessionId: id) { open(url) }
    }

    /// Between a group and the screen's edge.
    static let margin: CGFloat = 16
    /// Between the parts of a row.
    static let rowGap: CGFloat = 9

    var body: some View {
        content
            .padding(.top, 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
            .sheet(item: $round, onDismiss: {
                if let url = pendingLink {
                    pendingLink = nil
                    open(url)
                }
            }) { lap in
                if let inbox {
                    InboxRoundSheet(inbox: inbox, round: lap) { pendingLink = $0 }
                }
            }
            .opensEntity($opening, questions: inbox, inInbox: true, onOpenTask: open(task:), onLink: open(_:))
            .onChange(of: inbox?.teamId) { _, _ in round = nil; opening = nil; sourceOrder = [] }
            .sheet(isPresented: $showWorkspaceSetup) { WorkspaceSetupSheet() }
    }

    fileprivate var mentioned: [ChannelMention] { mentions?.list ?? [] }

    @ViewBuilder
    private var content: some View {
        if store.phase == .loaded, store.selectedTeam == nil {
            SetupEmptyState(title: "No team yet", message: "Your Inbox will show requests from your team once you join one.", actionTitle: "Set up a team") { showWorkspaceSetup = true }
        } else if let inbox, inbox.loaded || !mentioned.isEmpty {
            if inbox.waiting.isEmpty && inbox.snoozed.isEmpty && mentioned.isEmpty {
                if mentions?.tried == false {
                    ProgressView().tint(Theme.muted)
                } else {
                    PageEmptyState(image: "lucide-inbox", title: "You're all caught up",
                                   message: "When a Bot or task needs you to decide something, it shows up here. Answer it and it leaves the Inbox.",
                                   identifier: "inbox.empty")
                }
            } else {
                let groups = orderedGroups(inbox)
                List {
                    if !mentioned.isEmpty { InboxMentions(mentions: mentioned, teamId: inbox.teamId, viewerName: viewerName) }
                    ForEach(groups, id: \.[0].sourceId) { group in
                        Section {
                            ForEach(group) { question in
                                Button {
                                    if wide { inbox.selected = question.id }
                                    else {
                                        sourceOrder = groups.map { $0[0].sourceId }
                                        round = InboxRound(only: question)
                                    }
                                } label: {
                                    InboxLine(question: question, wide: wide, failure: inbox.failures[question.id])
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("inbox.row")
                                .listRowInsets(EdgeInsets(top: 0, leading: Self.margin + 14, bottom: 0, trailing: Self.margin + 14))
                                .listRowBackground(InboxRowBackground(
                                    first: question.id == group.first?.id, last: question.id == group.last?.id,
                                    // Wide, the open question stays marked.
                                    selected: wide && inbox.selected == question.id))
                                .listRowSeparator(.hidden)
                            }
                        } header: {
                            HStack(spacing: 8) {
                                InboxSource(question: group[0], chat: wide ? nil : store.channels.first { $0.botId == group[0].sourceId }?.title)
                                Spacer(minLength: 0)
                                if group.count > 1 {
                                    Button {
                                        sourceOrder = groups.map { $0[0].sourceId }
                                        round = InboxRound(group: group)
                                    } label: {
                                        Text("Review \(group.count)")
                                            .font(.system(size: 13, weight: .semibold))
                                            .foregroundStyle(Theme.attention)
                                            .fixedSize()
                                            .frame(minHeight: 32)
                                            .contentShape(Rectangle())
                                    }
                                    .textCase(nil)
                                    .buttonStyle(.plain)
                                    .accessibilityIdentifier("inbox.reviewGroup")
                                }
                            }
                            .listRowInsets(EdgeInsets(top: 0, leading: Self.margin + 4, bottom: 4, trailing: Self.margin))
                        }
                    }
                    if !inbox.snoozed.isEmpty { snoozed(inbox) }
                }
                // Grouped, not inset: the groups' corners and margins are drawn by InboxRowBackground.
                .listStyle(.grouped)
                .listSectionSpacing(wide ? 16 : 18)
                .environment(\.defaultMinListRowHeight, wide ? 44 : 46)
                .scrollContentBackground(.hidden)
                // Wide, a question is always open beside the list.
                .onChange(of: wide ? inbox.selected == nil : false, initial: true) { _, empty in
                    if empty { inbox.selected = inbox.groups.first?.first?.id }
                }
            }
        } else {
            ProgressView().tint(Theme.muted)
        }
    }
}

extension InboxPage {
    static func sectionTitle(_ title: Text) -> some View {
        title
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(Theme.body)
            .textCase(nil)
            .listRowInsets(EdgeInsets(top: 0, leading: margin + 4, bottom: 6, trailing: margin))
    }

    /// The snoozed questions, each with when it comes back and Unsnooze to bring it back now.
    /// They open nothing: a snoozed question is answered from its chat, or once it is back.
    fileprivate func snoozed(_ inbox: OpenQuestions) -> some View {
        Section {
            ForEach(inbox.snoozed) { question in
                HStack(spacing: 8) {
                    Text(question.request.question)
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.muted)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let until = question.snoozedDate {
                        Text(Snooze.returnTime(until)).font(.system(size: 13)).foregroundStyle(Theme.faint)
                    }
                    Button("Unsnooze") { Task { await inbox.snooze(question, until: nil) } }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.heading)
                        .frame(minHeight: 44)
                        .buttonStyle(.borderless)
                }
                .listRowInsets(EdgeInsets(top: 0, leading: Self.margin + 14, bottom: 0, trailing: Self.margin + 14))
                .listRowBackground(InboxRowBackground(
                    first: question.id == inbox.snoozed.first?.id, last: question.id == inbox.snoozed.last?.id, selected: false))
                .listRowSeparator(.hidden)
                .selectionDisabled()
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("inbox.snoozed")
            }
        } header: {
            Self.sectionTitle(Text("Snoozed"))
        }
    }
}

/// One row of a group: the group's rounded corners on its first and last row, and the
/// divider under every row but the last.
struct InboxRowBackground: View {
    let first: Bool
    let last: Bool
    let selected: Bool
    /// Where the divider starts.
    var divider: CGFloat = 14

    var body: some View {
        UnevenRoundedRectangle(
            topLeadingRadius: first ? 14 : 0, bottomLeadingRadius: last ? 14 : 0,
            bottomTrailingRadius: last ? 14 : 0, topTrailingRadius: first ? 14 : 0, style: .continuous)
            .fill(selected ? Theme.selected : Theme.surface)
            .overlay(alignment: .bottom) {
                if !last { Theme.separator.frame(height: 0.5).padding(.leading, divider) }
            }
            .padding(.horizontal, InboxPage.margin)
    }
}

/// A group's header: the Bot's face or the Task's runtime mark, and its name.
struct InboxSource: View {
    let question: BotQuestion
    var chat: String? = nil

    var body: some View {
        HStack(spacing: 8) {
            AgentAvatar(agentId: question.sourceId, runtime: question.bot?.agentRuntime ?? question.runtime, size: 18, showBadge: false)
            let name = question.bot?.displayTitle ?? question.title
            Text(verbatim: chat.flatMap { $0.isEmpty || $0 == name ? nil : "\(name) · \($0)" } ?? name)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.body)
                .lineLimit(1)
        }
        .textCase(nil)
    }
}

/// A row of the Inbox: its lines, what comes before and after them, and the chevron.
struct InboxRowLayout<Leading: View, Lines: View, Trailing: View>: View {
    @ViewBuilder let leading: Leading
    @ViewBuilder let lines: Lines
    @ViewBuilder let trailing: Trailing

    var body: some View {
        HStack(spacing: InboxPage.rowGap) {
            leading
            VStack(alignment: .leading, spacing: 3) { lines }
            Spacer(minLength: 0)
            trailing
            LucideIcon("chevron-right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.faint)
        }
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .contentShape(Rectangle())
    }
}

extension Text {
    /// A row's first line.
    func inboxTitle(lines: Int = 2) -> some View {
        font(.system(size: 16, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(lines)
    }

    /// The smaller lines under it.
    func inboxDetail(lines: Int = 2) -> some View {
        font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(lines).fixedSize(horizontal: false, vertical: true)
    }
}

private struct InboxLine: View {
    let question: BotQuestion
    let wide: Bool
    let failure: String?

    private var subtitle: String? {
        let task = question.bot == nil ? nil : question.title
        let detail: String?
        switch question.kind {
        case .connection: detail = String(localized: "Connection needed")
        case .computer: detail = String(localized: "Your turn on a computer")
        case .secret: detail = String(localized: "Secret needed")
        case .questions: return task ?? question.conclusion ?? AgentConversation.DecisionQuestion(question: question.request.question).asked.context
        }
        return [task, detail].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        Group {
            if wide {
                (Text(question.request.question).foregroundStyle(Theme.heading)
                    + Text(verbatim: question.bot == nil ? "" : " · \(question.title)").foregroundStyle(Theme.faint))
                    .font(.system(size: 15)).lineLimit(1)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            } else {
                InboxRowLayout {
                    EmptyView()
                } lines: {
                    Text(AgentConversation.DecisionQuestion(question: question.request.question).asked.title).inboxTitle()
                    if let subtitle { Text(subtitle).inboxDetail() }
                    if let failure {
                        Text("Couldn't send the answer · \(failure)").font(Theme.Text.caption).foregroundStyle(.red)
                    }
                } trailing: {
                    if case .questions(let count) = question.kind, count > 1 {
                        Text("\(count) questions").font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Theme.attention).fixedSize()
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(question.request.question))
        .accessibilityValue(Text(verbatim: [subtitle, failure].compactMap { $0 }.joined(separator: ". ")))
    }
}

/// A fixed list of cards from a single entry point. Later arrivals wait for
/// the next lap. A skip only advances the cursor, without changing the server or the draft.
struct InboxRound: Identifiable {
    let id = UUID()
    let ids: [String]

    init(group: [BotQuestion]) { ids = group.map(\.id) }

    init(only question: BotQuestion) { ids = [question.id] }

}

struct InboxRoundSheet: View {
    let inbox: OpenQuestions
    let round: InboxRound
    var openSource: ((BotQuestion) -> Void)? = nil
    var inInbox = true
    /// Opened by a link: the question it names shows, listed in the Inbox or not.
    var linked = false
    var botId: String? = nil
    let open: (URL) -> Void
    @Environment(\.dismiss) private var close
    @Environment(\.openURL) private var openURL
    @State private var cursor = 0
    @State private var sending: BotQuestion?
    // SwiftUI still draws the sheet during dismissal. Keep its last page mounted.
    @State private var lastVisible: BotQuestion?

    private var current: BotQuestion? {
        if let sending { return sending }
        let waiting = inInbox && !linked ? inbox.waiting : inbox.list
        for id in round.ids.dropFirst(cursor) {
            if let question = waiting.first(where: { $0.id == id }) { return question }
        }
        return nil
    }

    var body: some View {
        Group {
            if let question = current ?? lastVisible, let index = round.ids.firstIndex(of: question.id) {
                QuestionSheet(
                    question: question, showsSource: inInbox || question.sessionId != botId, teamId: inbox.teamId, questions: inbox, inInbox: inInbox,
                    onOpen: {
                        if let openSource { openSource(question) }
                        else { open(question.link(team: inbox.teamId)) }
                    },
                    onAnswer: { answer in
                        submit(question) { await inbox.answer(question, with: answer, inInbox: inInbox) }
                    },
                    snooze: { until in
                        submit(question) {
                            await inbox.snooze(question, until: until)
                            if inbox.failures[question.id] == nil { cursor = index + 1 }
                        }
                    },
                    onLink: { url in
                        guard EntityRef(url: url) != nil || AppLink(url) != nil else { return openURL(url) }
                        open(url)
                        close()
                    },
                    dismissWithReason: { reason in
                        submit(question) { await inbox.dismiss(question, reason: reason) }
                    },
                    progress: round.ids.count > 1 ? String(localized: "Card \(index + 1) of \(round.ids.count)") : nil,
                    skip: { cursor = index + 1 }
                )
                .id(question.id)
                .allowsHitTesting(current != nil)
                .disabled(sending != nil)
                .overlay { if sending != nil { ProgressView() } }
            }
        }
        .onChange(of: current?.id, initial: true) { _, _ in
            guard let question = current, let index = round.ids.firstIndex(of: question.id) else {
                close()
                return
            }
            lastVisible = question
            cursor = index
        }
    }

    // Keep the current sheet on screen until the server confirms. A refused answer stays editable.
    private func submit(_ question: BotQuestion, action: @escaping @MainActor () async -> Void) {
        guard sending == nil else { return }
        sending = question
        Task { @MainActor in
            await action()
            sending = nil
        }
    }
}
