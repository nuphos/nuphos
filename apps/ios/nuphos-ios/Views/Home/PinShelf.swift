import SwiftUI

/// Desktop's `SidebarBotPins`: pinned Bots and chats as faces above Bots, in
/// the order of the favorites Desktop shares. A face with a question or an
/// unread reply says its newest post in a bubble, unless it is the viewer's
/// own; then the face carries a dot, as Desktop's `PinMark`. While its chat
/// types, the bubble shows the typing dots, as the list row would. Of two adjacent
/// bubbles, one drops over the lower half of its face, as iMessage staggers them.
struct PinShelf: View {
    let pins: [AgentConversation]
    let open: (AgentConversation) -> Void
    @Environment(AgentStore.self) private var store

    /// Room above a face for its bubble, and how far the bubble's tail reaches into the face.
    static let lane: CGFloat = 22
    static let overlap: CGFloat = 21
    private static let tile: CGFloat = 76
    private static let pitch: CGFloat = 92

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 16) {
                ForEach(pins) { row in
                    PinContextTile(content: AnyView(tile(row)),
                        preview: AnyView(BotConversationPreview(conversation: row, title: store.title(of: row))),
                        identifier: "PinnedBot-\(row.sessionId)",
                        accessibilityLabel: store.title(of: row), accessibilityValue: statusLabel(row),
                        unpinTitle: row.isBot || row.botId != nil ? String(localized: "Unpin Bot") : String(localized: "Unpin"),
                        open: { open(row) }, unpin: { Task { await store.setPinned(false, row) } })
                        .frame(width: Self.tile, height: 100 + Self.lane)

                }
            }
            // Over every face, so a bubble may cover the top of a free neighbour,
            // and a lower bubble the lower half of the faces under it.
            .overlay(alignment: .topLeading) {
                let faces = pins.map(bubbled)
                // A face with a dot keeps its column, as Desktop's `bubbleSpan`, so no bubble hides the dot.
                let marked = pins.indices.map { !faces[$0] && [.waiting, .unread].contains(store.pinState(pins[$0])) }
                let top = Self.lanes(pins.indices.map { faces[$0] ? pressing(pins[$0]) : nil })
                ZStack(alignment: .topLeading) {
                    ForEach(Array(pins.enumerated()), id: \.element.id) { i, row in
                        if faces[i] {
                            // Each lane lends room on its own: a bubble in the other lane leaves this one free.
                            let peers = faces.indices.map { marked[$0] || faces[$0] && top[$0] == top[i] }
                            let before = Self.reach(peers, i, -1)
                            let after = Self.reach(peers, i, 1)
                            PinBubble(text: typing(row) ? nil : row.lastMessage?.text ?? "", title: store.title(of: row),
                                      waiting: store.pinState(row) == .waiting, below: !top[i],
                                      center: before + Self.tile / 2, roomy: before + after > 12)
                                // A lower bubble ends 2pt above the name: face 64, spacing 6.
                                .frame(width: before + Self.tile + after, height: Self.lane + (top[i] ? Self.overlap : 68))
                                .offset(x: CGFloat(i) * Self.pitch - before)
                        } else if marked[i] {
                            let waiting = store.pinState(row) == .waiting
                            ListRowMetrics.dot(waiting ? Theme.attention : Theme.unread)
                                .accessibilityElement()
                                .accessibilityLabel(waiting ? String(localized: "Needs your input") : String(localized: "Unread reply"))
                                .accessibilityIdentifier("PinMark-\(row.sessionId)")
                                .offset(x: CGFloat(i) * Self.pitch + Self.tile - 12, y: Self.lane)
                        }
                    }
                }
                .allowsHitTesting(false)
            }
            .padding(.horizontal, 16)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollIndicators(.hidden)
        .accessibilityIdentifier("PinnedBotsShelf")
    }

    /// How far a bubble may reach past its tile on one side. A neighbour with
    /// nothing on its face lends its whole pitch, shared half and half with a
    /// bubble beyond it; otherwise the bubble keeps its 6pt edge.
    static func reach(_ faces: [Bool], _ i: Int, _ dir: Int) -> CGFloat {
        let edge: CGFloat = 6, next = i + dir
        guard faces.indices.contains(next), !faces[next] else { return edge }
        return faces.indices.contains(next + dir) && faces[next + dir] ? pitch / 2 + edge : pitch
    }

    /// Which bubbles sit above their face. A bubble alone does; in a run of
    /// adjacent bubbles the most pressing one does and the rest alternate
    /// outward from it, below and above. Nil is a face without a bubble.
    static func lanes(_ pressing: [Date?]) -> [Bool] {
        var top = pressing.map { _ in true }
        var start = 0
        while start < pressing.count {
            guard pressing[start] != nil else { start += 1; continue }
            var end = start
            while end + 1 < pressing.count, pressing[end + 1] != nil { end += 1 }
            let anchor = (start...end).max { pressing[$0]! < pressing[$1]! }!
            for k in start...end { top[k] = (k - anchor).isMultiple(of: 2) }
            start = end + 1
        }
        return top
    }

    /// A question waiting on you comes first, then the newest post.
    private func pressing(_ row: AgentConversation) -> Date {
        store.pinState(row) == .waiting ? .distantFuture : row.lastActiveAt
    }

    private func tile(_ row: AgentConversation) -> some View {
        let title = store.title(of: row)
        return VStack(spacing: 6) {
            if row.isChannel {
                ChatIcon(faces: row.faces ?? [], title: title, size: 64)
            } else {
                AgentAvatar(agentId: row.sessionId, runtime: row.agentRuntime, size: 64)
            }
            Text(title)
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.heading)
                .lineLimit(2)
                .multilineTextAlignment(.center)
        }
        .padding(.top, Self.lane)
        .frame(width: Self.tile, alignment: .top)
        .frame(minHeight: 100 + Self.lane, alignment: .top)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func statusLabel(_ row: AgentConversation) -> String {
        switch store.pinState(row) {
        case .waiting: String(localized: "Needs your input")
        case .running: String(localized: "Running")
        case .unread: String(localized: "Unread posts")
        case .read: ""
        }
    }

    /// A chat that types says so over the face, as its row would (#3522). Otherwise a
    /// question or an unread reply says the newest post, unless it is the viewer's
    /// own; other work says nothing.
    private func bubbled(_ row: AgentConversation) -> Bool {
        if typing(row) { return true }
        guard [.waiting, .unread].contains(store.pinState(row)), let last = row.lastMessage else { return false }
        return last.mine != true
    }

    private func typing(_ row: AgentConversation) -> Bool {
        row.botTyping(in: store.observations, team: row.teamId ?? store.selectedTeam?.id ?? "")
    }
}

/// The newest post over an unread face, iMessage style: up to two lines, its
/// tail on the face, its body sliding to stay inside the room it was given.
/// No text is a chat that types: the dots stand in for the post to come.
private struct PinBubble: View {
    let text: String?
    /// Its face's name, for VoiceOver while it types.
    let title: String
    let waiting: Bool
    /// Over the lower half of the face, its tail pointing up.
    let below: Bool
    let center: CGFloat
    /// A neighbour lent its tile, so an attachment can say its name.
    let roomy: Bool
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        BubbleLayout(center: center, below: below) {
            HStack(alignment: .top, spacing: 4) {
                if waiting {
                    Circle().fill(Theme.attention).frame(width: 7, height: 7).padding(.top, 4)
                }
                switch text {
                case nil:
                    TypingDots(size: 5).frame(height: 15).accessibilityLabel("\(title) is thinking")
                // A post with only files has no text, as the list's preview line.
                case ""?:
                    LucideIcon("paperclip", size: 14).foregroundStyle(Theme.body).padding(.vertical, 0.5)
                    if roomy { Text("Attachment").foregroundStyle(Theme.body).fixedSize() }
                case let text?:
                    Text(text).foregroundStyle(Theme.heading).lineLimit(2)
                }
            }
            .font(.system(size: 12))
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Theme.raised, in: .rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).stroke(Theme.outline, lineWidth: 0.5) }
            Tail()
                .fill(Theme.raised)
                .overlay { Tail(open: true).stroke(Theme.outline, lineWidth: 0.5) }
                .frame(width: 12, height: 6)
                .scaleEffect(y: below ? -1 : 1)
        }
        .compositingGroup()
        .shadow(color: .black.opacity(scheme == .dark ? 0.4 : 0.1), radius: 4, y: 2)
    }
}

/// The bubble's tail: a triangle pointing down, or just its two sides.
private struct Tail: Shape {
    var open = false
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.minX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
            if !open { path.closeSubpath() }
        }
    }
}

/// Puts the tail over the face and centres the body above it, or for a lower
/// bubble ends the body at the bottom with the tail on top, slid to stay inside the bounds.
private struct BubbleLayout: Layout {
    let center: CGFloat
    let below: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 2 else { return }
        let size = subviews[0].sizeThatFits(ProposedViewSize(width: min(168, bounds.width), height: nil))
        let x = min(max(center - size.width / 2, 0), bounds.width - size.width)
        // The tail tucks half a point under the body, hiding its outline there.
        subviews[0].place(at: CGPoint(x: bounds.minX + x, y: bounds.maxY - (below ? 0 : 5.5)), anchor: .bottomLeading,
                          proposal: ProposedViewSize(size))
        subviews[1].place(at: CGPoint(x: bounds.minX + center, y: bounds.maxY - (below ? size.height - 0.5 : 0)), anchor: .bottom,
                          proposal: ProposedViewSize(width: 12, height: 6))
    }
}


/// Each face owns its UIKit interaction, including when hosted in a List header.
private struct PinContextTile: UIViewRepresentable {
    let content: AnyView
    let preview: AnyView
    let identifier: String
    let accessibilityLabel: String
    let accessibilityValue: String
    let unpinTitle: String
    let open: () -> Void
    let unpin: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> UIView {
        let host = UIHostingController(rootView: content)
        context.coordinator.host = host
        let view = host.view!
        view.backgroundColor = .clear
        view.isAccessibilityElement = true
        view.accessibilityIdentifier = identifier
        view.accessibilityLabel = accessibilityLabel
        view.accessibilityValue = accessibilityValue
        view.accessibilityTraits = .button
        view.addGestureRecognizer(UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap)))
        view.addInteraction(UIContextMenuInteraction(delegate: context.coordinator))
        return view
    }
    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.host?.rootView = content
        view.accessibilityIdentifier = identifier
        view.accessibilityLabel = accessibilityLabel
        view.accessibilityValue = accessibilityValue
    }
    final class Coordinator: NSObject, UIContextMenuInteractionDelegate {
        var parent: PinContextTile
        var host: UIHostingController<AnyView>?
        init(_ parent: PinContextTile) { self.parent = parent }
        @objc func tap() { parent.open() }
        func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
            configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
            UIContextMenuConfiguration(identifier: parent.identifier as NSString, previewProvider: {
                let controller = UIHostingController(rootView: self.parent.preview)
                controller.preferredContentSize = controller.sizeThatFits(in: CGSize(width: 320, height: 480))
                return controller
            }, actionProvider: { _ in
                UIMenu(children: [UIAction(title: self.parent.unpinTitle, image: UIImage(named: "lucide-pin-off")) { _ in
                    self.parent.unpin()
                }])
            })
        }
    }
}
