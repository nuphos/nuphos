import SwiftUI

/// Desktop's `SidebarBotPins`: pinned Bots and chats as faces above Bots, in
/// the order of the favorites Desktop shares. A face with an unread reply says
/// its newest post in a bubble, unless it is the viewer's own; a question is
/// the Inbox's. A face never carries a dot, as on Desktop. While its chat
/// types, the bubble shows the typing dots, as the list row would.
struct PinShelf: View {
    let pins: [AgentConversation]
    let open: (AgentConversation) -> Void
    @Environment(AgentStore.self) private var store

    /// Room above a face for its bubble, and how far the bubble's tail reaches into the face.
    static let bubbleLane: CGFloat = 22
    static let overlap: CGFloat = 21
    /// The room above the faces is only kept while a bubble needs it, so the shelf sits snug under the toolbar.
    private var lane: CGFloat { pins.contains(where: bubbled) ? Self.bubbleLane : 0 }
    private static let tile: CGFloat = 88
    private static let pitch: CGFloat = 104

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 16) {
                ForEach(pins) { row in
                    PinContextTile(content: AnyView(tile(row)),
                        preview: AnyView(BotConversationPreview(conversation: row, title: store.title(of: row))),
                        identifier: "PinnedBot-\(row.sessionId)",
                        tileRect: CGRect(x: 0, y: lane, width: Self.tile, height: 112),
                        accessibilityLabel: store.title(of: row), accessibilityValue: statusLabel(row),
                        unpinTitle: row.isBot || row.botId != nil ? String(localized: "Unpin Bot") : String(localized: "Unpin"),
                        open: { open(row) }, unpin: { Task { await store.setPinned(false, row) } })
                        .frame(width: Self.tile, height: 112 + lane)

                }
            }
            // Over every face, so a bubble may cover the top of a free neighbour.
            .overlay(alignment: .topLeading) {
                let faces = pins.map(bubbled)
                ZStack(alignment: .topLeading) {
                    ForEach(Array(pins.enumerated()), id: \.element.id) { i, row in
                        if faces[i] {
                            let before = Self.reach(faces, i, -1)
                            let after = Self.reach(faces, i, 1)
                            PinBubble(text: typing(row) ? nil : row.lastMessage?.text ?? "", title: store.title(of: row),
                                      center: before + Self.tile / 2, roomy: before + after > 12)
                                .frame(width: before + Self.tile + after, height: Self.bubbleLane + Self.overlap)
                                .offset(x: CGFloat(i) * Self.pitch - before)
                        }
                    }
                }
                .allowsHitTesting(false)
            }
            .padding(.horizontal, 16)
            // Room for a lifted face's shadow: the scroll view would cut it at the content's edge.
            .padding(.top, 12)
        }
        .scrollClipDisabled()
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

    private func tile(_ row: AgentConversation) -> some View {
        let title = store.title(of: row)
        return VStack(spacing: 6) {
            if row.isChannel {
                ChatIcon(faces: row.faces ?? [], title: title, size: 76, groupPhoto: row.groupPhoto)
            } else {
                AgentAvatar(agentId: row.sessionId, runtime: row.agentRuntime, size: 76)
            }
            Text(title)
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.heading)
                .lineLimit(2)
                .multilineTextAlignment(.center)
        }
        .padding(.top, lane)
        .frame(width: Self.tile, alignment: .top)
        .frame(minHeight: 112 + lane, alignment: .top)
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

    /// A chat that types says so over the face, as its row would (#3522). Otherwise an
    /// unread reply says the newest post, unless it is the viewer's own. A question
    /// waits in the Inbox, so it neither bubbles nor hides an unread reply.
    private func bubbled(_ row: AgentConversation) -> Bool {
        if typing(row) { return true }
        guard store.unread.contains(team: team(row), session: row.sessionId), let last = row.lastMessage else { return false }
        return last.mine != true
    }

    private func typing(_ row: AgentConversation) -> Bool {
        row.botTyping(in: store.observations, team: team(row))
    }

    private func team(_ row: AgentConversation) -> String { row.teamId ?? store.selectedTeam?.id ?? "" }
}

/// The newest post over an unread face, iMessage style: up to two lines, its
/// tail on the face, its body sliding to stay inside the room it was given.
/// No text is a chat that types: the dots stand in for the post to come.
private struct PinBubble: View {
    let text: String?
    /// Its face's name, for VoiceOver while it types.
    let title: String
    let center: CGFloat
    /// A neighbour lent its tile, so an attachment can say its name.
    let roomy: Bool
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        BubbleLayout(center: center) {
            HStack(alignment: .top, spacing: 4) {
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

/// Puts the tail over the face and centres the body above it, slid to stay inside the bounds.
private struct BubbleLayout: Layout {
    let center: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 2 else { return }
        let size = subviews[0].sizeThatFits(ProposedViewSize(width: min(168, bounds.width), height: nil))
        let x = min(max(center - size.width / 2, 0), bounds.width - size.width)
        // The tail tucks half a point under the body, hiding its outline there.
        subviews[0].place(at: CGPoint(x: bounds.minX + x, y: bounds.maxY - 5.5), anchor: .bottomLeading,
                          proposal: ProposedViewSize(size))
        subviews[1].place(at: CGPoint(x: bounds.minX + center, y: bounds.maxY), anchor: .bottom,
                          proposal: ProposedViewSize(width: 12, height: 6))
    }
}


/// Each face owns its UIKit interaction, including when hosted in a List header.
private struct PinContextTile: UIViewRepresentable {
    let content: AnyView
    let preview: AnyView
    let identifier: String
    /// The whole tile (face and name): the lifted preview is cut to this rounded rectangle.
    let tileRect: CGRect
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
        /// Lifts the whole tile, face and name, as a rounded rectangle so the lift shadow
        /// follows its shape instead of the default square box.
        private func facePreview(_ interaction: UIContextMenuInteraction) -> UITargetedPreview? {
            guard let view = interaction.view else { return nil }
            let parameters = UIPreviewParameters()
            parameters.backgroundColor = .clear
            let path = UIBezierPath(roundedRect: parent.tileRect, cornerRadius: 20)
            parameters.visiblePath = path
            parameters.shadowPath = path
            return UITargetedPreview(view: view, parameters: parameters)
        }
        func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
            configuration: UIContextMenuConfiguration, highlightPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
            facePreview(interaction)
        }
        func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
            configuration: UIContextMenuConfiguration, dismissalPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
            facePreview(interaction)
        }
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
