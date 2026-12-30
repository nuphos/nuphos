import SwiftUI

/// Conversation context, read through the same APIs as Desktop's Agent summary.
/// It never asks a desktop device for its tabs or navigation history.
struct AgentSummaryPanel: View {
    @Bindable var session: ChatSession
    let close: () -> Void
    let archive: () -> Void
    /// Shown first: a Bot's details lead with the Bot's card, and are laid out
    /// as Desktop's Bot details (#2983).
    var lead: AnyView?
    /// Under the Bot's questions: what it may use, as Desktop's Bot details has it.
    var access: AnyView?
    var editTrigger: ((String) -> Void)? = nil
    let openSession: (AgentConversation) -> Void
    @Environment(AgentStore.self) private var store
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.openURL) private var openURL
    @State private var questions: OpenQuestions?
    @State private var triggers: [ConversationTrigger] = []
    @State private var triggersFailed = false
    @State private var loading = true
    @State private var showTriggers = false
    @State private var selectedQuestion: BotQuestion?
    @State private var guestChats: [BotGuestChat] = []
    @State private var guestChat: BotGuestChat?

    private var children: [AgentConversation] { store.tasks(under: session.sessionId, team: session.teamId) }
    private var isBotDetails: Bool { lead != nil }
    // Desktop's Bot details has no Triggers; here they stay with the owner who can change them.
    private var showsTriggers: Bool { !isBotDetails || session.canManage }
    private var title: LocalizedStringKey { isBotDetails ? "Bot details" : "Task summary" }
    private var pending: [BotQuestion] {
        let ids = Set([session.sessionId] + children.map(\.sessionId))
        // Needs your input, less the snoozed, which wait on nobody till their time (#6646). Not the Inbox's
        // `waiting`: that may list another Task's card for the same computer screen instead of this one's.
        return questions?.list.filter { ids.contains($0.sessionId) && !$0.request.isSnoozed(at: .now) } ?? []
    }
    private var changes: [SessionResource] {
        session.resources.filter { $0.provider == "github" || $0.provider == "linear" }
    }
    private var background: [SummaryBackgroundWork] {
        SummaryBackgroundWork.items(session.runtimeObservation?.snapshot, live: session.liveToolOutput)
    }
    private var hasContent: Bool {
        !pending.isEmpty || !changes.isEmpty || !children.isEmpty || !background.isEmpty
            || !triggers.isEmpty || !session.downloads.isEmpty
    }

    var body: some View {
        NavigationStack {
            ScrollView {
              VStack(alignment: .leading, spacing: 16) {
                if let lead { lead }
                SummaryCard("Needs your input") {
                    if pending.isEmpty {
                        Text("No questions waiting for you.").foregroundStyle(Theme.body)
                    } else {
                        ForEach(pending) { question in
                            Button { selectedQuestion = question } label: {
                                summaryRow(question.request.question, subtitle: question.title, icon: "circle-help")
                            }
                        }
                    }
                }
                if let access { access }
                if !session.isBot && !isBotDetails {
                  SummaryCard("Task actions") {
                    Button(action: archive) {
                        Label { Text("Archive") } icon: { LucideIcon("archive") }
                    }
                    .buttonStyle(.bordered)
                    .disabled(session.isArchived || !session.canArchive)
                  }
                }
                if !background.isEmpty {
                    SummaryCard("Background tasks") {
                        ForEach(background) { work in
                            DisclosureGroup {
                                // The group centers what is narrower than itself.
                                BackgroundWorkOutput(work: work).frame(maxWidth: .infinity, alignment: .leading)
                            } label: { summaryRow(work.title, subtitle: "Running", icon: "terminal") }
                        }
                    }
                }
                // Bot details leaves out Changes, as on Desktop (#4080): they belong to the Bot's tasks.
                if !isBotDetails && !changes.isEmpty {
                    SummaryCard("Changes") {
                        ForEach(changes) { resource in
                            Link(destination: resource.url) {
                                summaryRow(resource.title, subtitle: "\(resource.chip) · \(resource.state)", icon: "git-pull-request")
                            }
                        }
                    }
                }
                if !children.isEmpty {
                    SummaryCard("Sub-tasks") {
                        ForEach(children) { child in
                            Button { openSession(child) } label: {
                                if isBotDetails {
                                    BotTaskRow(task: child, state: store.indicator(for: child, team: session.teamId))
                                } else {
                                    summaryRow(child.displayTitle, subtitle: state(child), icon: "layers")
                                }
                            }.buttonStyle(.plain).accessibilityIdentifier("summary.task")
                        }
                    }
                }
                // A Bot's details only, and only its owner's: the server answers no one else.
                if isBotDetails && session.ownsChat && !guestChats.isEmpty {
                    BotGuestChatsCard(chats: guestChats) { guestChat = $0 }
                }
                if !session.downloads.isEmpty {
                    SummaryCard("Files") {
                        ForEach(session.downloads, id: \.groupId) { group in
                            TransferCard(groupIds: [group.groupId], fromUser: false, files: group.readyFiles) {
                                try await session.transferGroup($0)
                            }
                        }
                    }
                }
                if showsTriggers {
                SummaryCard("Triggers") {
                    if triggers.isEmpty {
                        Text("Ask here to schedule recurring work.").foregroundStyle(Theme.body)
                    } else {
                        ForEach(triggers) { trigger in
                            Button { showTriggers = true } label: {
                                summaryRow(trigger.name, subtitle: trigger.enabled ? trigger.schedule : "Paused", icon: "clock")
                            }.buttonStyle(.plain)
                            .accessibilityIdentifier("summary-trigger-\(trigger.id)")
                        }
                    }
                }
                }
                if !loading && questions?.loaded == false {
                    Group {
                        Button("Couldn't load questions. Retry") { Task { await refresh() } }
                    }
                }
                if triggersFailed {
                    Group {
                        Button("Couldn't load schedules. Retry") { Task { await refresh() } }
                    }
                }
                if loading {
                    Group { ProgressView().frame(maxWidth: .infinity) }
                } else if !isBotDetails && !hasContent && questions?.loaded == true && !triggersFailed {
                    Group {
                        ContentUnavailableView {
                            Label { Text("Nothing here yet") } icon: { LucideIcon("layers", size: 32) }
                        } description: {
                            Text("Questions, changes, sub-tasks and files from this task appear here as work progresses.")
                        }
                    }
                }
              }.padding(Theme.Space.large)
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if sizeClass == .regular {
                    HStack {
                        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.heading)
                        Spacer()
                        Button(action: close) { LucideIcon("x").frame(width: 44, height: 44) }
                            .accessibilityLabel("Close summary")
                    }.padding(.leading, 16).padding(.trailing, 4).background(Theme.canvas)
                }
            }
            .background(Theme.canvas)
            .font(Theme.Text.secondary)
            .foregroundStyle(Theme.body)
            .tint(Theme.heading)
            .accessibilityIdentifier("agent-summary-list")
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.visible, for: .navigationBar)
            .toolbar {
                if sizeClass != .regular {
                    // Closing is at the top left with an X, as the Account sheet does.
                    ToolbarItem(placement: .cancellationAction) {
                        Button(action: close) { LucideIcon("x") }.accessibilityLabel(isBotDetails ? "Close details" : "Close summary")
                    }
                }
            }
            .refreshable { await refresh(reloadSession: !session.loadDenied) }
            .task {
                questions = OpenQuestions(token: store.token, teamId: session.teamId)
                var retryFailed = true
                while !Task.isCancelled {
                    await refresh(reloadSession: !session.loaded || (retryFailed && session.loadError != nil && !session.loadDenied))
                    retryFailed = false
                    do { try await Task.sleep(for: .seconds(20)) } catch { return }
                }
            }
            .sheet(item: $selectedQuestion) { question in
                if let questions {
                    InboxRoundSheet(inbox: questions, round: InboxRound(only: question), openSource: openQuestion,
                                    inInbox: false, botId: session.sessionId, open: open(link:))
                }
            }
            .sheet(item: $guestChat) { chat in
                BotGuestChatView(chat: chat, botId: session.sessionId, teamId: session.teamId, token: store.token,
                                 close: { guestChat = nil }, openLink: open(link:))
            }
            .sheet(isPresented: $showTriggers) {
                ConversationTriggers(teamId: session.teamId, sessionId: session.sessionId, token: store.token,
                                     readOnly: !session.canManage, onEdit: editTrigger)
            }
        }
    }

    private func summaryRow(_ title: String, subtitle: String, icon: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            LucideIcon(icon, size: 14).foregroundStyle(Theme.body).padding(.top, 2)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(2)
                if !subtitle.isEmpty { Text(subtitle).font(.caption).foregroundStyle(Theme.body).lineLimit(2) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .multilineTextAlignment(.leading)
        .padding(.vertical, 3)
    }

    private func state(_ task: AgentConversation) -> String {
        let state = store.indicator(for: task, team: session.teamId)
        return state == .waiting ? String(localized: "Needs your input") : state.isRunning ? String(localized: "Running") : String(localized: "Idle")
    }

    private func openQuestion(_ question: BotQuestion) {
        if let child = children.first(where: { $0.sessionId == question.sessionId }) { openSession(child) }
        else { close() }
    }

    /// Nuphos pages open in the app, as a conversation's links do, with the question and the summary
    /// closed over them; anything else leaves.
    private func open(link url: URL) {
        guard PushNotifications.shared.open(url) else { openURL(url); return }
        selectedQuestion = nil
        guestChat = nil
        close()
    }

    private func refresh(reloadSession: Bool = false) async {
        if reloadSession {
            await Task { await session.revalidate() }.value
            guard !Task.isCancelled else { return }
        }
        await questions?.refresh()
        guard !Task.isCancelled else { return }
        await session.refreshResources()
        await session.refreshDownloads()
        if isBotDetails && session.ownsChat {
            let listed: BotGuestChats? = try? await WorkspaceAPI.request(
                "agent/conversations/\(session.sessionId)/guest-chats",
                query: [URLQueryItem(name: "teamId", value: session.teamId)], token: store.token)
            guard !Task.isCancelled else { return }
            // A failed read keeps what was listed; the next poll tries again.
            if let listed { guestChats = listed.chats }
        }
        guard showsTriggers else { loading = false; return }
        do {
            let result: [ConversationTrigger] = try await WorkspaceAPI.request("agent/triggers", query: [
                URLQueryItem(name: "teamId", value: session.teamId),
                URLQueryItem(name: "targetSessionId", value: session.sessionId),
            ], token: store.token)
            guard !Task.isCancelled else { return }
            triggers = result
            triggersFailed = false
        } catch {
            guard !Task.isCancelled else { return }
            triggersFailed = true
        }
        loading = false
    }
}

struct SummaryCard<Content: View>: View {
    let title: LocalizedStringKey
    /// Beside the title, at the end of its line.
    var trailing: AnyView?
    @ViewBuilder var content: Content
    init(_ title: LocalizedStringKey, trailing: AnyView? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.trailing = trailing
        self.content = content()
    }
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.medium) {
            HStack {
                Text(title).font(.system(.subheadline, weight: .semibold)).foregroundStyle(Theme.heading)
                Spacer(minLength: 8)
                trailing
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Theme.Space.large)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.card).stroke(Theme.hairline, lineWidth: 1))
    }
}

/// An open row of Background tasks. A view of its own, so a closed row never cuts its output.
private struct BackgroundWorkOutput: View {
    let work: SummaryBackgroundWork
    var body: some View {
        let shown = work.shown
        if shown.text.isEmpty {
            Text("Running").foregroundStyle(Theme.body)
        } else {
            VStack(alignment: .leading, spacing: Theme.Space.small) {
                if shown.isCut {
                    Text("Earlier output is hidden.").font(.footnote).foregroundStyle(Theme.body)
                }
                Text(shown.text).font(.caption.monospaced()).textSelection(.enabled)
            }
        }
    }
}

struct SummaryBackgroundWork: Identifiable {
    /// The most of a command's output a row shows, in UTF-16 units, as on Android.
    private static let maxShown = 6_000

    let id: String
    let title: String
    let output: String

    /// The end of the output, and whether earlier text is left out. Read from the
    /// end, so a long output costs no more, and by whole characters.
    var shown: (text: Substring, isCut: Bool) {
        var start = output.endIndex
        var length = 0
        while start > output.startIndex {
            let previous = output.index(before: start)
            length += output[previous].utf16.count
            guard length <= Self.maxShown else { return (output[start...], true) }
            start = previous
        }
        return (output[...], false)
    }

    static func items(_ snapshot: JSONValue?, live: LiveToolOutput) -> [Self] {
        let terminals = (snapshot?["tools"]?.arrayValue ?? []).compactMap { tool -> Self? in
            guard let terminal = tool["terminal"], terminal["status"]?.stringValue == "running",
                  let id = tool["id"]?.stringValue else { return nil }
            let printed = live.text(id)
            return Self(id: id, title: terminal["command"]?.stringValue ?? "Command",
                        output: printed.isEmpty ? terminal["output"]?.stringValue ?? "" : printed)
        }
        let listed = Set(terminals.map(\.id))
        let tasks = (snapshot?["asyncTasks"]?.objectValue ?? [:]).sorted { $0.key < $1.key }.compactMap { key, task -> Self? in
            let state = task["state"]?.stringValue ?? ""
            guard !["completed", "failed", "cancelled", "stopped"].contains(state),
                  !listed.contains(task["toolCallId"]?.stringValue ?? "") else { return nil }
            return Self(id: task["id"]?.stringValue ?? key, title: task["name"]?.stringValue ?? key, output: "")
        }
        return terminals + tasks
    }
}

extension ConversationIndicator {
    var isRunning: Bool { self == .turn || self == .background }
    /// Waiting for you, then running, then the rest.
    fileprivate var rank: Int { self == .waiting ? 0 : isRunning ? 1 : 2 }
}

extension AgentStore {
    /// The Tasks a conversation dispatched: waiting for you first, then running,
    /// then the rest, newest first within each.
    func tasks(under parent: String, team: String) -> [AgentConversation] {
        conversations.filter { $0.parentSessionId == parent }.sorted {
            (indicator(for: $0, team: team).rank, $1.lastActiveAt) < (indicator(for: $1, team: team).rank, $0.lastActiveAt)
        }
    }
}
