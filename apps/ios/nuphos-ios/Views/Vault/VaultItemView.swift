import SwiftUI
import UniformTypeIdentifiers

/// One item: masked until revealed, copied to the clipboard only for a minute. The value lives in
/// this view's state and goes with it when the app leaves the foreground.
struct VaultItemView: View {
    let store: VaultStore
    let item: VaultAPI.Summary

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var read: (value: String, seen: String)?
    @State private var revealed = false
    @State private var editing = false
    @State private var deleting = false
    @State private var error: String?

    var body: some View {
        List {
            Section {
                if let read {
                    Text(revealed ? read.value : String(repeating: "•", count: 12))
                        .font(.system(size: 15, design: .monospaced))
                        .foregroundStyle(Theme.heading)
                    Button(revealed ? "Hide" : "Reveal") { revealed.toggle() }
                    Button("Copy") { copy(read.value) }
                } else if let error {
                    Text(error).foregroundStyle(.red)
                    Button("Try again") { Task { await open() } }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            } footer: {
                Text("Copied values are removed from the clipboard after a minute and never leave this iPhone.")
            }
            .listRowBackground(Theme.surface)
            Section("Shared with") {
                Text(store.deviceNames(item.deviceIds)).foregroundStyle(Theme.body)
            }
            .listRowBackground(Theme.surface)
            Section {
                Button("Delete item", role: .destructive) { deleting = true }
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle(item.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if read != nil {
                ToolbarItem(placement: .primaryAction) { Button("Edit") { editing = true } }
            }
        }
        .task { await open() }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { read = nil; revealed = false; if !editing { dismiss() } }
        }
        .sheet(isPresented: $editing) {
            VaultItemEditor(store: store, name: item.name, value: read?.value ?? "", seen: read?.seen)
        }
        .confirmationDialog("Delete this item?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task {
                    do { try await store.delete(item.name); dismiss() } catch { self.error = error.localizedDescription }
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .vaultPrivacyCover()
    }

    private func open() async {
        error = nil
        do { read = try await store.read(item.name) } catch { self.error = error.localizedDescription }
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

    @Environment(\.dismiss) private var dismiss
    @State private var newName = ""
    @State private var busy = false
    @State private var error: String?

    init(store: VaultStore, name: String?, value: String, seen: String?) {
        self.store = store
        self.name = name
        self.seen = seen
        _value = State(initialValue: value)
    }

    var body: some View {
        NavigationStack {
            Form {
                if name == nil {
                    Section("Name") {
                        TextField("github-token", text: $newName)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    .listRowBackground(Theme.surface)
                }
                Section("Value") {
                    TextEditor(text: $value)
                        .font(.system(size: 15, design: .monospaced))
                        .frame(minHeight: 160)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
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
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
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
            try await store.save(name ?? newName, value: value, seen: seen)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
