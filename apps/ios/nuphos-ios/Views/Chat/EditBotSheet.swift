import SwiftUI

/// A Bot's owner edits what Desktop's Edit Bot does: name, character, the tint
/// it sits on, and its instructions. Save sends only what changed.
struct EditBotSheet: View {
    /// The Bot as the sheet opened. `@State` keeps these, so a Bot changed elsewhere meanwhile is
    /// not mistaken for an edit and written back over (#8438).
    @State private var title: String
    @State private var avatar: String
    @State private var background: String
    @State private var instructions: String
    let save: (_ title: String?, _ face: (avatar: String, background: String)?, _ instructions: String?) async throws -> Void
    let pickableFaces: () async -> Set<String>?
    @Environment(\.dismiss) private var dismiss
    @State private var pickable: Set<String>?
    @State private var name: String
    @State private var face: String
    @State private var tint: String
    @State private var text: String
    @State private var saving = false
    @State private var failure: String?

    /// A Bot keeps the face it already wears, even when the team can no longer pick it.
    private var faces: [String] {
        BotAvatars.files.map { $0.replacingOccurrences(of: ".svg", with: "") }
            .filter { (pickable?.contains($0) ?? true) || $0 == avatar }
    }
    private let tints = ["none"] + BotAvatars.backgrounds.keys.sorted { BotAvatars.backgroundHex($0) < BotAvatars.backgroundHex($1) } + BotAvatars.scenes

    init(title: String, avatar: String, background: String?, instructions: String?,
         pickableFaces: @escaping () async -> Set<String>?,
         save: @escaping (String?, (avatar: String, background: String)?, String?) async throws -> Void) {
        _title = State(initialValue: title)
        _avatar = State(initialValue: avatar)
        _background = State(initialValue: background ?? "none")
        _instructions = State(initialValue: instructions ?? "")
        self.pickableFaces = pickableFaces
        self.save = save
        _name = State(initialValue: title)
        _face = State(initialValue: avatar)
        _tint = State(initialValue: background ?? "none")
        _text = State(initialValue: instructions ?? "")
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    field("Name") {
                        TextField("Name", text: $name)
                            .accessibilityIdentifier("edit-bot-name")
                            .padding(.horizontal, 14)
                            .frame(height: 44)
                            .background(Theme.muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                    }
                    field("Character") {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 6), spacing: 10) {
                            ForEach(faces, id: \.self) { option in
                                Button { face = option } label: {
                                    Image(BotAvatars.asset(named: option) ?? "").resizable().scaledToFit()
                                        .padding(3)
                                        .background(AvatarBackground(name: tint))
                                        .overlay(Circle().stroke(option == face ? Theme.heading : .clear, lineWidth: 2))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(option)
                                .accessibilityAddTraits(option == face ? .isSelected : [])
                            }
                        }
                    }
                    field("Background") {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 30, maximum: 30), spacing: 10)], alignment: .leading, spacing: 10) {
                            ForEach(tints, id: \.self) { option in
                                Button { tint = option } label: {
                                    AvatarBackground(name: option).frame(width: 30, height: 30)
                                        .overlay(Circle().stroke(Theme.hairline, lineWidth: 1))
                                        .overlay(Circle().stroke(option == tint ? Theme.heading : .clear, lineWidth: 2).padding(-3))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(option)
                                .accessibilityAddTraits(option == tint ? .isSelected : [])
                            }
                        }
                    }
                    field("Instructions") {
                        TextEditor(text: $text)
                            .accessibilityIdentifier("edit-bot-instructions")
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 140)
                            .padding(8)
                            .background(Theme.muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                            .overlay(alignment: .topLeading) {
                                if text.isEmpty {
                                    Text("Tell this Bot how to work…").foregroundStyle(Theme.muted)
                                        .padding(.horizontal, 13).padding(.vertical, 16).allowsHitTesting(false)
                                }
                            }
                    }
                }
                .padding(20)
            }
            .background(Theme.canvas)
            .task { pickable = await pickableFaces() }
            .navigationTitle("Edit Bot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { commit() }.disabled(trimmed.isEmpty || trimmed.count > 120 || saving)
                }
            }
            .alert("Could not save Bot", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
        }
        .presentationDetents([.large])
    }

    private func field<Content: View>(_ label: LocalizedStringKey, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label).font(.subheadline.weight(.medium)).foregroundStyle(Theme.muted)
            content()
        }
    }

    private func commit() {
        saving = true
        Task {
            do {
                try await save(
                    trimmed == title ? nil : trimmed,
                    face == avatar && tint == background ? nil : (face, tint),
                    text == instructions ? nil : text
                )
                dismiss()
            } catch {
                failure = error.localizedDescription
            }
            saving = false
        }
    }
}
