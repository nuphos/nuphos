import SwiftUI

// The Nuphos objects a post names (#6602), as the desktop draws them: card rows under the
// post, chips in its text, and the marks both wear.

extension ResolvedEntity.Tone {
    var color: Color {
        switch self {
        case .quiet: Theme.muted
        case .attention: Theme.attention
        case .success: Theme.success
        case .warning: Theme.warning
        }
    }
}

/// The object's own mark: a to-do's ring or check, a clock, an Inbox tray, a face.
private struct EntityGlyph: View {
    let entity: ResolvedEntity
    let size: CGFloat

    var body: some View {
        switch entity.kind {
        case .todo:
            if entity.done {
                LucideIcon("check", size: size * 0.62)
                    .foregroundStyle(.white)
                    .frame(width: size, height: size)
                    .background(Theme.success, in: Circle())
            } else {
                LucideIcon("circle", size: size).foregroundStyle(entity.line().tone.color)
            }
        case .trigger:
            if entity.status == "paused" {
                LucideIcon("pause", size: size).foregroundStyle(Theme.warning)
            } else {
                LucideIcon("clock", size: size).foregroundStyle(Theme.body)
            }
        case .decision:
            LucideIcon("inbox", size: size).foregroundStyle(entity.line().tone.color)
        case .thread:
            if entity.bot == true {
                AgentAvatar(agentId: entity.id, runtime: entity.agentRuntime, size: size, showBadge: false)
            } else {
                RuntimeMark(runtime: entity.agentRuntime, size: size)
            }
        }
    }
}

/// A card row's leading lane: the to-do's ring and a Bot's face bare, anything else on a tile.
private struct EntityLead: View {
    let entity: ResolvedEntity

    var body: some View {
        if entity.kind == .todo || (entity.kind == .thread && entity.bot == true) {
            EntityGlyph(entity: entity, size: entity.kind == .todo ? 19 : 28).frame(width: 28, height: 28)
        } else {
            EntityGlyph(entity: entity, size: 15)
                .frame(width: 28, height: 28)
                // Tinted for what waits on someone: an Inbox card still open, a paused schedule.
                .background(tint, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }

    private var tint: Color {
        switch entity.status {
        case "pending": Theme.attention.opacity(0.1)
        case "paused": Theme.warning.opacity(0.1)
        default: Theme.sunken
        }
    }
}

/// A running object's dot, with its halo; one waiting on the viewer, without.
private struct EntityDot: View {
    let tone: ResolvedEntity.Tone

    var body: some View {
        Circle().fill(tone.color)
            .frame(width: 6, height: 6)
            .background(Circle().fill(tone == .success ? tone.color.opacity(0.2) : .clear).frame(width: 12, height: 12))
    }
}

/// The mark before a state's words in the meta line.
private struct EntityStateMark: View {
    let entity: ResolvedEntity
    let tone: ResolvedEntity.Tone

    var body: some View {
        if entity.kind == .thread, entity.status == "running" || entity.status == "waiting" {
            EntityDot(tone: tone)
        } else if let icon = tone == .success ? "check" : Self.icons[entity.status] {
            LucideIcon(icon, size: 11)
        }
    }

    private static let icons = ["snoozed": "moon", "withdrawn": "undo-2", "archived": "archive"]
}

/// One object as a card row; unavailable, a muted row with nothing to open. Without `onOpen`, it only shows.
struct EntityRow: View {
    /// Nil while it is read.
    let entity: ResolvedEntity?
    var onOpen: ((ResolvedEntity) -> Void)?
    var divided = false

    var body: some View {
        Group {
            if let entity, entity.accessible {
                let open = entity.opens ? onOpen : nil
                if let open {
                    Button { open(entity) } label: { row(entity, opens: true) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("entity.\(entity.kind.rawValue).\(entity.id)")
                } else {
                    row(entity, opens: false)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("entity.\(entity.kind.rawValue).\(entity.id)")
                }
            } else if entity != nil {
                unavailable
            } else {
                Color.clear
            }
        }
        .frame(height: 48)
        .overlay(alignment: .top) {
            // Between rows, inset past the leading lane.
            if divided { Theme.hairline.frame(height: 1).padding(.leading, 52) }
        }
    }

    private func row(_ entity: ResolvedEntity, opens: Bool) -> some View {
        let line = entity.line()
        return HStack(spacing: 12) {
            EntityLead(entity: entity)
            VStack(alignment: .leading, spacing: 1) {
                Text(entity.title)
                    .font(.subheadline)
                    .foregroundStyle(line.struck ? Theme.muted : entity.done ? Theme.body : Theme.heading)
                    .strikethrough(line.struck)
                HStack(spacing: 4) {
                    Text(line.kind)
                    if let state = line.state {
                        Text(verbatim: "·").accessibilityHidden(true)
                        HStack(spacing: 4) {
                            EntityStateMark(entity: entity, tone: line.tone)
                            Text(state)
                        }
                        .foregroundStyle(line.tone.color)
                    }
                }
                .font(.caption)
                .foregroundStyle(Theme.muted)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            if opens { LucideIcon("chevron-right", size: 14).foregroundStyle(Theme.muted) }
        }
        .padding(.horizontal, 12)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
    }

    private var unavailable: some View {
        HStack(spacing: 12) {
            LucideIcon("unlink", size: 14)
                .frame(width: 28, height: 28)
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Theme.outline, style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
            VStack(alignment: .leading, spacing: 1) {
                Text("Item unavailable").font(.subheadline)
                Text("Removed or not shared with you").font(.caption)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .foregroundStyle(Theme.muted)
        .padding(.horizontal, 12)
        .frame(maxHeight: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Item unavailable"))
    }
}

/// The objects a post carries, under it: one card, one grouped card for two or three, and
/// past three the first three and a row opening all of them.
struct EntityTray: View {
    let refs: [EntityRef]
    let entities: [EntityRef: ResolvedEntity]
    let onOpen: (ResolvedEntity) -> Void

    @State private var all = false

    private var more: Int { refs.count - 3 }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        VStack(spacing: 0) {
            rows(more > 0 ? Array(refs.prefix(3)) : refs, open: onOpen)
            if more > 0 {
                Button { all = true } label: {
                    Text("+\(more) more")
                        .font(.footnote)
                        .foregroundStyle(Theme.body)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                        .padding(.leading, 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .frame(height: 40)
                .overlay(alignment: .top) { Theme.hairline.frame(height: 1).padding(.leading, 52) }
                .accessibilityIdentifier("entity.more")
            }
        }
        .frame(maxWidth: 380)
        .clipShape(shape)
        .modifier(TrayCard(lone: refs.count == 1 && entities[refs[0]]?.accessible == false, shape: shape))
        .sheet(isPresented: $all) {
            NavigationStack {
                ScrollView {
                    VStack(spacing: 0) {
                        rows(refs) { entity in
                            all = false
                            onOpen(entity)
                        }
                    }
                    .padding(8)
                }
                .navigationTitle("Items")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { all = false } } }
            }
            .presentationDetents([.medium, .large])
        }
    }

    private func rows(_ shown: [EntityRef], open: @escaping (ResolvedEntity) -> Void) -> some View {
        ForEach(Array(shown.enumerated()), id: \.element) { index, ref in
            EntityRow(entity: entities[ref], onOpen: open, divided: index > 0)
        }
    }

    /// One the viewer cannot see stands alone as a dashed outline.
    private struct TrayCard: ViewModifier {
        let lone: Bool
        let shape: RoundedRectangle

        func body(content: Content) -> some View {
            if lone {
                content.overlay(shape.strokeBorder(Theme.outline, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            } else {
                content.raisedCard(cornerRadius: Theme.Radius.card)
            }
        }
    }
}

/// An object named mid-sentence: a chip that lifts off the bubble. Its text label taps it, as a link.
struct EntityChip: View {
    /// Nil while it is read.
    let entity: ResolvedEntity?
    /// The link's own words, shown until the object is read.
    let text: String

    static let height: CGFloat = 26
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 7, style: .continuous) }

    var body: some View {
        Group {
            if let entity, !entity.accessible {
                HStack(spacing: 4) {
                    LucideIcon("unlink", size: 12)
                    Text("Unavailable")
                }
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 7)
                .frame(height: Self.height)
                .overlay(shape.strokeBorder(Theme.outline, style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
            } else {
                HStack(spacing: 4) {
                    if let entity { resolved(entity) } else { Text(text).foregroundStyle(Theme.heading) }
                }
                .padding(.horizontal, 7)
                .frame(height: Self.height)
                .background(Theme.raised, in: shape)
                .overlay(shape.strokeBorder(Theme.hairline))
            }
        }
        .font(.footnote)
        .lineLimit(1)
    }

    @ViewBuilder private func resolved(_ entity: ResolvedEntity) -> some View {
        let line = entity.line()
        EntityGlyph(entity: entity, size: 13)
        Text(entity.title)
            .foregroundStyle(line.struck ? Theme.muted : entity.done ? Theme.body : Theme.heading)
            .strikethrough(line.struck)
            .truncationMode(.tail)
        if line.tone == .attention || (line.tone == .success && entity.kind == .thread) {
            EntityDot(tone: line.tone)
        } else if entity.kind == .decision, line.tone == .success {
            LucideIcon("check", size: 12).foregroundStyle(Theme.success)
        }
    }
}

/// An object opening over a chat or the Inbox: one a question's link names, until it is read, or one already read.
enum OpeningEntity: Equatable {
    case link(EntityRef)
    case read(ResolvedEntity)
}

extension OpeningEntity? {
    /// Starts opening `ref`, unless an object is already open: one tap on a link can be reported twice, and the
    /// second would close the sheet the first opened.
    mutating func follow(_ ref: EntityRef) {
        if case .read = self { return }
        self = .link(ref)
    }
}

extension View {
    /// Opens the object in `opening` where it lives: a Trigger among its Bot's, a Bot or Task as its chat, and
    /// a to-do or Inbox card in a sheet, as is a linked one the viewer cannot see. `onLink` opens a link in that
    /// sheet's question once the sheet has closed.
    func opensEntity(_ opening: Binding<OpeningEntity?>, questions: OpenQuestions?, inInbox: Bool,
                     onOpenTask: @escaping (String) -> Void, onLink: @escaping (URL) -> Void) -> some View {
        modifier(EntityOpener(opening: opening, questions: questions, inInbox: inInbox, onOpenTask: onOpenTask, onLink: onLink))
    }
}

private struct EntityOpener: ViewModifier {
    @Binding var opening: OpeningEntity?
    let questions: OpenQuestions?
    let inInbox: Bool
    let onOpenTask: (String) -> Void
    let onLink: (URL) -> Void
    @State private var next: URL?

    private var link: EntityRef? { if case .link(let ref) = opening { ref } else { nil } }
    private var shown: ResolvedEntity? { if case .read(let entity) = opening { entity } else { nil } }

    func body(content: Content) -> some View {
        content
            .task(id: link) {
                guard let link, let questions else { return }
                let entity = await questions.resolve([link])?[link] ?? .unavailable(link)
                guard !Task.isCancelled else { return }
                if entity.kind == .thread, entity.opens {
                    opening = nil
                    onOpenTask(entity.id)
                } else {
                    opening = .read(entity)
                }
            }
            .sheet(isPresented: Binding(get: { shown != nil }, set: { if !$0 { opening = nil } }), onDismiss: {
                guard let url = next else { return }
                next = nil
                onLink(url)
            }) {
                if let entity = shown, let questions {
                    if entity.kind == .trigger, entity.opens, let bot = entity.target?.sessionId {
                        ConversationTriggers(teamId: questions.teamId, sessionId: bot, token: questions.token, opening: entity.id)
                    } else {
                        EntitySheet(entity: entity, questions: questions, inInbox: inInbox, onOpenTask: onOpenTask) { next = $0 }
                    }
                }
            }
    }
}

/// A to-do or Inbox card opened over the chat or the Inbox, so what is under it stays where it was. An
/// Inbox card still open is answered here; any other shows as it is now.
struct EntitySheet: View {
    let entity: ResolvedEntity
    /// Opens the Task the object belongs to.
    let onOpenTask: (String) -> Void
    /// Opens a link in its question, once the sheet has closed.
    let open: (URL) -> Void
    private let inInbox: Bool

    @State private var decision: InboxRound?
    @State private var questions: OpenQuestions
    @Environment(\.dismiss) private var dismiss

    /// In the Inbox a card is answered in the Inbox's own `questions`, so its list drops it; a chat's list
    /// only its Bot's, so there the sheet reads the card itself.
    init(entity: ResolvedEntity, questions: OpenQuestions, inInbox: Bool, onOpenTask: @escaping (String) -> Void,
         open: @escaping (URL) -> Void) {
        self.entity = entity
        self.inInbox = inInbox
        self.onOpenTask = onOpenTask
        self.open = open
        _questions = State(initialValue: inInbox ? questions : OpenQuestions(token: questions.token, teamId: questions.teamId))
    }

    private var session: String? { entity.target?.sessionId }
    private var question: BotQuestion? {
        questions.list.first { $0.sessionId == session && $0.request.id == entity.id }
    }

    var body: some View {
        Group {
            if let decision {
                InboxRoundSheet(inbox: questions, round: decision, openSource: { onOpenTask($0.sessionId) },
                                inInbox: inInbox, linked: true, open: open)
            } else {
                object.presentationDetents([.medium, .large])
            }
        }
        .task {
            guard entity.kind == .decision, entity.status == "pending", let session else { return }
            if inInbox {
                if question == nil { await questions.refresh() }
            } else {
                await questions.refresh { BotQuestions.open(rows: $0.filter { $0.sessionId == session }) }
            }
            if let question { decision = InboxRound(only: question) }
        }
    }

    private var object: some View {
        NavigationStack {
            ScrollView {
                EntityRow(entity: entity).raisedCard(cornerRadius: Theme.Radius.card).padding(16)
            }
            .navigationTitle(entity.line().kind)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                if session != nil {
                    ToolbarItem(placement: .bottomBar) { Button("Open Task", action: openTask).accessibilityIdentifier("entity.openTask") }
                }
            }
        }
    }

    private func openTask() {
        guard let session else { return }
        dismiss()
        onOpenTask(session)
    }
}
