import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// A message's reactions as chips under it: the emoji and how many reacted.
/// A chip you are in is marked, and tapping it takes your reaction back;
/// tapping someone else's adds yours. Holding a chip names who reacted.
/// Read-only viewers see the chips but cannot tap them.
struct MessageReactionsView: View {
    let reactions: MessageReactions
    let messageId: String
    /// The server's reactions on the message.
    let server: [MessageReaction]
    var trailing = false
    /// Whether the add button shows on a message no one reacted to yet, where
    /// no menu offers it (a chat whose text is selectable in place).
    var offersAddAlone = false
    /// Opens the picker; nil where the viewer cannot react.
    var onAdd: (() -> Void)?

    var body: some View {
        let shown = reactions.shown(messageId, server: server)
        let canAdd = onAdd != nil && reactions.viewer != nil
        if !shown.isEmpty || (offersAddAlone && canAdd) {
            FlowLayout(spacing: 6, trailing: trailing) {
                ForEach(shown, id: \.emoji) { group in chip(group) }
                if canAdd, let onAdd { add(onAdd, alone: shown.isEmpty) }
            }
            .padding(.horizontal, 2)
            .accessibilityElement(children: .contain)
        }
    }

    /// Next to chips it is one of them; alone, only the faint icon.
    private func add(_ action: @escaping () -> Void, alone: Bool) -> some View {
        Button(action: action) {
            LucideIcon("smile-plus", size: 14)
                .foregroundStyle(alone ? Theme.muted.opacity(0.7) : Theme.muted)
                .frame(width: alone ? 28 : 34, height: 28)
                .overlay(Capsule().strokeBorder(alone ? .clear : Theme.outline))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Add reaction")
        .accessibilityIdentifier("reaction.add")
    }

    private func chip(_ group: MessageReaction) -> some View {
        let mine = group.includes(reactions.viewer)
        let label = group.label(viewer: reactions.viewer)
        return Button {
            // A read-only viewer may still hold the chip to see who reacted.
            guard reactions.viewer != nil else { return }
            Task { await reactions.toggle(group, on: messageId, server: server) }
        } label: {
            HStack(spacing: 4) {
                Text(group.emoji).font(.system(size: 15))
                Text(verbatim: "\(group.by.count)")
                    .font(Theme.Text.caption.monospacedDigit())
                    .foregroundStyle(mine ? Theme.heading : Theme.muted)
            }
            .padding(.horizontal, 9)
            .frame(height: 28)
            .background(mine ? Theme.sunken : .clear, in: Capsule())
            .overlay(Capsule().strokeBorder(mine ? Theme.heading.opacity(0.45) : Theme.outline))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .contextMenu {
            Text(label)
        }
        .accessibilityLabel(label)
        .accessibilityAddTraits(mine ? .isSelected : [])
        .accessibilityIdentifier("reaction.\(group.emoji)")
    }
}

/// The picker: your recent reactions on top, then any emoji from the emoji keyboard.
/// The emoji picked becomes your reaction.
struct ReactionPicker: View {
    let onPick: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var recent = RecentReactions.list()

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Add reaction")
                .font(Theme.Text.secondary.weight(.semibold))
                .foregroundStyle(Theme.heading)
            HStack(spacing: 4) {
                ForEach(recent, id: \.self) { emoji in
                    Button { pick(emoji) } label: {
                        Text(emoji)
                            .font(.system(size: 28))
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("reaction.recent.\(emoji)")
                }
            }
            #if canImport(UIKit)
            EmojiField(onEmoji: pick)
                .frame(height: 1)
                .opacity(0.01)
                .accessibilityHidden(true)
            #endif
        }
        .padding(.horizontal, 20)
        .padding(.top, 20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .presentationDetents([.height(140)])
        .presentationDragIndicator(.visible)
        .accessibilityIdentifier("reaction.picker")
    }

    private func pick(_ emoji: String) {
        dismiss()
        onPick(emoji)
    }
}

#if canImport(UIKit)
/// A field that opens on the emoji keyboard, where every emoji is searchable,
/// and hands over the first emoji typed.
private struct EmojiField: UIViewRepresentable {
    let onEmoji: (String) -> Void

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.tintColor = .clear
        field.autocorrectionType = .no
        field.delegate = context.coordinator
        DispatchQueue.main.async { field.becomeFirstResponder() }
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.onEmoji = onEmoji
    }

    func makeCoordinator() -> Coordinator { Coordinator(onEmoji: onEmoji) }

    final class Field: UITextField {
        override var textInputMode: UITextInputMode? {
            UITextInputMode.activeInputModes.first { $0.primaryLanguage == "emoji" } ?? super.textInputMode
        }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var onEmoji: (String) -> Void
        init(onEmoji: @escaping (String) -> Void) { self.onEmoji = onEmoji }

        func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            if let emoji = string.first(where: \.isPickedEmoji) { onEmoji(String(emoji)) }
            return false
        }
    }
}
#endif
