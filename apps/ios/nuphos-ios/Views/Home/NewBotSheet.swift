import SwiftUI

/// "+" on Bots: a name and a face, then the new Bot's 1:1 chat opens (#1691).
/// It stays open, with what was picked, when creating fails, and says why.
/// With no runtime chosen, Create asks for one first, then creates (#3947).
struct NewBotSheet: View {
    /// Read when needed, not from the environment: see `RuntimePickerSheet`.
    let hasRuntime: () -> Bool
    /// The faces the team can pick, passed in like `hasRuntime`, for the same reason.
    let pickableFaces: () async -> Set<String>?
    let create: (_ title: String, _ avatar: String) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var pickable: Set<String>?
    @State private var name = ""
    @State private var face = BotAvatars.files[Int.random(in: 0..<BotAvatars.defaultCount)].replacingOccurrences(of: ".svg", with: "")
    @State private var creating = false
    @State private var failure: String?
    @State private var choosingRuntime = false
    @FocusState private var nameFocused: Bool

    private var title: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var faces: [String] {
        BotAvatars.files.map { $0.replacingOccurrences(of: ".svg", with: "") }.filter { pickable?.contains($0) ?? true }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    Image(BotAvatars.asset(named: face) ?? "").resizable().scaledToFit()
                        .frame(width: 88, height: 88)
                        .background(Circle().fill(Theme.avatarBackground(nil)))
                        .accessibilityHidden(true)
                    TextField("Name", text: $name)
                        .focused($nameFocused)
                        .submitLabel(.done)
                        .padding(.horizontal, 14)
                        .frame(height: 44)
                        .background(Theme.muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 6), spacing: 10) {
                        ForEach(faces, id: \.self) { option in
                            Button { face = option } label: {
                                Image(BotAvatars.asset(named: option) ?? "").resizable().scaledToFit()
                                    .padding(3)
                                    .overlay(Circle().stroke(option == face ? Theme.heading : .clear, lineWidth: 2))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(option)
                            .accessibilityAddTraits(option == face ? .isSelected : [])
                        }
                    }
                }
                .padding(20)
            }
            .background(Theme.canvas)
            .navigationTitle("New Bot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        if hasRuntime() { make() } else { choosingRuntime = true }
                    }
                    .disabled(title.isEmpty || title.count > 120 || creating)
                }
            }
            .onAppear { nameFocused = true }
            .task {
                pickable = await pickableFaces()
                // The face drawn at random may be one the team can't pick, and the backend would refuse it.
                if !faces.contains(face), let open = faces.randomElement() { face = open }
            }
            .sheet(isPresented: $choosingRuntime, onDismiss: { if hasRuntime() { make() } }) {
                RuntimePickerSheet()
            }
            .alert("Couldn't create Bot", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
        }
        .presentationDetents([.large])
    }

    private func make() {
        creating = true
        Task {
            do {
                try await create(title, face)
                dismiss()
            } catch {
                failure = error.localizedDescription
            }
            creating = false
        }
    }
}
