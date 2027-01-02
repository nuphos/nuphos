import SwiftUI
import UniformTypeIdentifiers

/// One item: masked until revealed, copied to the clipboard only for a minute. The value lives in
/// this view's state and goes with it when the app leaves the foreground.
struct VaultItemView: View {
    let store: VaultStore
    let name: String

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var read: (value: String, seen: String)?
    @State private var revealed = false
    @State private var editing = false
    @State private var deleting = false
    @State private var error: String?
    @State private var actionError: String?

    /// The list's latest entry: an edit changes who it is shared with only on the server.
    private var item: VaultAPI.Summary? { store.items.first { $0.name == name } }

    var body: some View {
        List {
            Section {
                if let read {
                    Text(revealed ? read.value : String(repeating: "•", count: 12))
                        .font(.system(size: 15, design: .monospaced))
                        .foregroundStyle(Theme.heading)
                    Button(revealed ? "Hide" : "Reveal") { revealed.toggle() }
                    Button("Copy") { copy(read.value) }
                } else if let refusal = store.refusal(name) {
                    Text(refusal).foregroundStyle(Theme.body)
                } else if let error {
                    if !error.isEmpty { Text(error).foregroundStyle(.red) }
                    Button("Try again") { Task { await open() } }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            } footer: {
                Text("Copied values are removed from the clipboard after a minute and never leave this iPhone.")
            }
            .listRowBackground(Theme.surface)
            Section("Shared with") {
                Text(store.deviceNames(item?.deviceIds ?? [])).foregroundStyle(Theme.body)
            }
            .listRowBackground(Theme.surface)
            Section {
                Button("Delete item", role: .destructive) { deleting = true }
            } footer: {
                if let actionError { Text(actionError).foregroundStyle(.red) }
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if read != nil {
                ToolbarItem(placement: .primaryAction) { Button("Edit") { editing = true } }
            }
        }
        // Opens by itself once the list says another device shared it with this phone.
        .task(id: store.refusal(name)) { await open() }
        .onChange(of: scenePhase) { _, phase in
            // Face ID makes the scene inactive while it asks, so only the background closes the item.
            if phase == .background { read = nil; revealed = false; if !editing { dismiss() } }
        }
        .sheet(isPresented: $editing, onDismiss: reopen) {
            VaultItemEditor(
                store: store, name: name, value: read?.value ?? "", seen: read?.seen, sharedWith: item?.deviceIds ?? []
            )
        }
        .confirmationDialog("Delete this item?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task {
                    do { try await store.delete(name); dismiss() } catch { actionError = error.localizedDescription }
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .vaultPrivacyCover()
    }

    /// The editor saved a new value and `updatedAt`: read them again rather than show the old ones.
    private func reopen() {
        read = nil
        revealed = false
        Task { await open() }
    }

    private func open() async {
        error = nil
        guard store.refusal(name) == nil else { return }
        do { read = try await store.read(name) } catch VaultDeviceKey.Failure.cancelled { error = "" } catch { self.error = error.localizedDescription }
    }

    private func copy(_ value: String) {
        UIPasteboard.general.setItems(
            [[UTType.utf8PlainText.identifier: value]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(60)]
        )
    }
}

/// A new item, or a new value for an existing one (sealed under a new item key either way).
struct VaultItemEditor: View {
    let store: VaultStore
    let name: String?
    @State var value: String
    let seen: String?
    let sharedWith: [String]?

    @Environment(\.dismiss) private var dismiss
    @State private var newName = ""
    @State private var busy = false
    @State private var error: String?

    init(store: VaultStore, name: String?, value: String, seen: String?, sharedWith: [String]?) {
        self.store = store
        self.name = name
        self.seen = seen
        self.sharedWith = sharedWith
        _value = State(initialValue: value)
    }

    var body: some View {
        NavigationStack {
            Form {
                if name == nil {
                    Section("Name") {
                        TextField(text: $newName) { Text(verbatim: "github-token") }
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    .listRowBackground(Theme.surface)
                }
                Section {
                    TextEditor(text: $value)
                        .font(.system(size: 15, design: .monospaced))
                        .frame(minHeight: 160)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Value")
                } footer: {
                    if name == nil, !store.leftOut.isEmpty {
                        Text("This item won’t be shared with \(store.leftOut.map(\.name).joined(separator: ", ")). To include a device, approve it before you save. This app can’t add one later.")
                    }
                }
                .listRowBackground(Theme.surface)
                if let error {
                    Section { Text(error).foregroundStyle(.red) }.listRowBackground(Theme.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle(name ?? String(localized: "New item"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(busy || value.isEmpty || (name ?? newName).isEmpty)
                }
            }
        }
        .vaultPrivacyCover()
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            try await store.save(name ?? newName, value: value, sharedWith: sharedWith, seen: seen)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
