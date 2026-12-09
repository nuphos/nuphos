import SwiftUI

/// Account → Vault: the devices that hold this person's secrets, and the items shared with them.
/// Matches Desktop's Vault page, for one person's own vault.
struct VaultView: View {
    @State private var store: VaultStore
    @State private var approving: VaultAPI.Device?
    @State private var removing: VaultAPI.Device?
    @State private var deleting: VaultAPI.Summary?
    @State private var adding = false
    @State private var busy = false
    @State private var actionError: String?

    init(token: String, userId: String) {
        _store = State(initialValue: VaultStore(token: token, userId: userId))
    }

    var body: some View {
        List {
            switch store.phase {
            case .loading:
                Section { ProgressView().frame(maxWidth: .infinity) }.listRowBackground(Theme.surface)
            case .failed(let message):
                Section {
                    Text("Couldn’t load your Vault. \(message)").foregroundStyle(Theme.body)
                    Button("Retry") { Task { await store.load() } }
                }
                .listRowBackground(Theme.surface)
            case .loaded:
                thisDeviceSection
                devicesSection
                itemsSection
            }
            if let actionError {
                Section { Text(actionError).foregroundStyle(.red) }.listRowBackground(Theme.surface)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Vault")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if store.canOpenItems {
                ToolbarItem(placement: .primaryAction) {
                    Button { adding = true } label: { LucideIcon("plus") }.accessibilityLabel("New item")
                }
            }
        }
        .task { await store.load() }
        .refreshable { await store.load() }
        .sheet(isPresented: $adding) { VaultItemEditor(store: store, name: nil, value: "", seen: nil, sharedWith: nil) }
        .alert(approveTitle, isPresented: shown($approving), presenting: approving) { device in
            Button("Approve") { run { try await store.approve(device, confirmed: store.fingerprint(of: device)) } }
            Button("Cancel", role: .cancel) {}
        } message: { device in
            Text("Approve only if this code is the one shown on that device.\n\n\(store.fingerprint(of: device))")
        }
        .confirmationDialog("Remove this device?", isPresented: shown($removing), titleVisibility: .visible, presenting: removing) { device in
            Button("Remove", role: .destructive) { run { try await store.remove(device) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("It can no longer read items that are shared with it from now on.")
        }
        .confirmationDialog("Delete this item?", isPresented: shown($deleting), titleVisibility: .visible, presenting: deleting) { item in
            Button("Delete", role: .destructive) { run { try await store.delete(item.name) } }
            Button("Cancel", role: .cancel) {}
        }
        .vaultPrivacyCover()
    }

    private var approveTitle: String {
        approving.map { String(localized: "Approve \($0.name)?") } ?? ""
    }

    private var thisDeviceSection: some View {
        Section {
            if store.thisDevice == nil {
                Button("Add this iPhone to your Vault") { run { try await store.enroll() } }
                    .disabled(busy)
            } else if store.thisDevice?.state == .pending {
                Text("Waiting for approval from a device already in your Vault.").foregroundStyle(Theme.body)
            }
        } footer: {
            Text("Secrets are encrypted on your devices. Nuphos stores only ciphertext and can never read them.")
        }
        .listRowBackground(Theme.surface)
    }

    private var devicesSection: some View {
        Section("Devices") {
            ForEach(store.devices) { device in
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(device.name).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                        if device.id == store.mine?.deviceId { badge("This device") }
                        if device.state == .pending { badge("Waiting for approval") }
                    }
                    Text(store.fingerprint(of: device)).font(.system(size: 13, design: .monospaced)).foregroundStyle(Theme.muted)
                    if device.state == .pending && device.id != store.mine?.deviceId && store.canOpenItems {
                        Button("Approve…") { approving = device }.buttonStyle(.bordered).controlSize(.small).disabled(busy)
                    }
                }
                .padding(.vertical, 2)
                .swipeActions {
                    Button("Remove", role: .destructive) { removing = device }
                }
            }
        }
        .listRowBackground(Theme.surface)
    }

    private var itemsSection: some View {
        Section("Items") {
            if store.items.isEmpty {
                Text("No items yet.").foregroundStyle(Theme.muted)
            }
            ForEach(store.items) { item in
                NavigationLink {
                    VaultItemView(store: store, name: item.name)
                } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(item.name).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                        Text("Shared with \(store.deviceNames(item.deviceIds))")
                            .font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(2)
                    }
                }
                .swipeActions {
                    Button("Delete", role: .destructive) { deleting = item }
                }
            }
        }
        .listRowBackground(Theme.surface)
    }

    private func badge(_ title: LocalizedStringKey) -> some View {
        Text(title)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(Theme.brandText)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Theme.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            .fixedSize()
    }

    private func shown<T>(_ value: Binding<T?>) -> Binding<Bool> {
        Binding { value.wrappedValue != nil } set: { if !$0 { value.wrappedValue = nil } }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        busy = true
        actionError = nil
        Task {
            defer { busy = false }
            do { try await work() } catch VaultDeviceKey.Failure.cancelled {} catch { actionError = error.localizedDescription }
        }
    }
}
