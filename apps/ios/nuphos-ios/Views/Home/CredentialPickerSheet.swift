import SwiftUI

/// Picks the Credentials a new conversation may use, grouped by provider.
struct CredentialPickerSheet: View {
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Binding var selection: CredentialSelection
    var scope: CredentialScope = .credentials
    /// An integration question's providers: only the credentials that answer it are offered.
    var providers: [String]? = nil

    private var title: String { scope == .devices ? String(localized: "Computers") : String(localized: "Credentials") }
    private var symbol: String { scope == .devices ? "laptopcomputer" : "key" }
    private var catalog: CredentialCatalog? { store.credentialCatalog?.scoped(to: scope).answering(providers) }
    /// All has nothing to pick, as on the desktop: the list shows once the switch is off.
    private var listHidden: Bool { providers == nil && selection.isAll(in: scope) }

    private func allSwitch(in catalog: CredentialCatalog) -> some View {
        Section {
            Toggle(scope == .devices ? "All computers" : "All credentials", isOn: Binding(
                get: { selection.isAll(in: scope) },
                set: { selection.setAll($0, in: catalog, scope: scope) }
            ))
            .font(.system(size: 15))
            .foregroundStyle(Theme.heading)
        } footer: {
            Text(scope == .devices ? "Includes computers added later." : "Includes credentials added later.")
        }
        .listRowBackground(Theme.surface)
    }

    var body: some View {
        NavigationStack {
            Group {
                if let catalog {
                    if catalog.isEmpty {
                        ContentUnavailableView(scope == .devices ? "No computers connected" : "No credentials connected", systemImage: symbol, description: Text(scope == .devices ? "Connect a computer to your team in Nuphos to use it here." : "Connect cloud accounts and integrations in Nuphos to use them here."))
                    } else {
                        List {
                            // An integration question picks one credential to connect: no All there.
                            if providers == nil { allSwitch(in: catalog) }
                            ForEach(listHidden ? [] : catalog.sections, id: \.provider.id) { section in
                                Section {
                                    ForEach(section.items.filter { !$0.offline || selection.contains($0) }) { item in
                                        Button {
                                            selection.toggle(item)
                                        } label: {
                                            HStack(spacing: 12) {
                                                VStack(alignment: .leading, spacing: 2) {
                                                    Text(item.label).font(.system(size: 15)).foregroundStyle(Theme.heading)
                                                    if let detail = item.detail {
                                                        Text(detail).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
                                                    }
                                                }
                                                Spacer()
                                                LucideIcon(systemName: selection.contains(item) ? "checkmark.circle.fill" : "circle")
                                                    .font(.system(size: 20))
                                                    .foregroundStyle(selection.contains(item) ? Theme.heading : Theme.muted)
                                            }
                                        }
                                        .buttonStyle(.plain)
                                    }
                                } header: {
                                    HStack(spacing: 8) {
                                        if let symbol = section.provider.symbol {
                                            LucideIcon(systemName: symbol).font(.system(size: 13))
                                        } else {
                                            BrandLogo(name: section.provider.logo, size: 16)
                                        }
                                        Text(section.provider.title)
                                    }
                                }
                                .listRowBackground(Theme.surface)
                            }
                        }
                        .scrollContentBackground(.hidden)
                    }
                } else if let error = store.credentialCatalogError {
                    ContentUnavailableView {
                        Label("Couldn't load \(title)", image: "lucide-wifi-off")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("Try again") { Task { await store.loadCredentialOptions(force: true) } }
                            .buttonStyle(.bordered)
                    }
                } else {
                    ProgressView("Loading \(title)…").tint(Theme.muted)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if let catalog, !catalog.isEmpty, !listHidden {
                        if selection.containsAll(in: catalog) {
                            Button("Clear all") { selection.clearAll(scope: scope) }
                        } else {
                            Button("Select all") { selection.selectAll(in: catalog) }
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            // Always ask the server: a connector unbound and rebound since launch
            // must not be offered under its old id.
            .task { await store.loadCredentialOptions(force: true) }
            .refreshable { await store.loadCredentialOptions(force: true) }
        }
        .tint(Theme.heading)
    }
}

/// Composer controls for credentials, devices, and permission mode. Bound to the
/// store on the home page (defaults for new chats) or to a session.
struct ComposerControls: View {
    @Environment(AgentStore.self) private var store
    @Binding var selection: CredentialSelection
    @Binding var mode: PermissionMode
    /// The open conversation; nil on the home composer (a new chat).
    var session: ChatSession?
    /// Opens the open conversation's runtime switcher; nil leaves its runtime chip out.
    var switchRuntime: (() -> Void)? = nil
    @State private var showDevices = false
    @State private var showPicker = false
    @State private var showModes = false
    @State private var showRuntimes = false
    @State private var showModel = false

    // Runtime and model first, so a phone shows them without scrolling the row.
    var body: some View {
        runtimeChip

        if let session, !session.isNew, session.isNativeRuntime, session.sessionConfig?.status != .unsupported {
            Button { showModel = true } label: {
                ComposerChip(systemImage: session.sessionConfig?.isFast == true ? "bolt.fill" : "cpu", title: session.modelTitle, isActive: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Model settings")
            .sheet(isPresented: $showModel) { ModelSettingsSheet(session: session).presentationDetents([.medium, .large]) }
            .task(id: session.sessionId) {
                while !Task.isCancelled {
                    await session.refreshSessionConfig()
                    do { try await Task.sleep(for: .seconds(10)) } catch { return }
                }
            }
            .onChange(of: session.isStreaming) { _, streaming in
                if !streaming { Task { await session.refreshSessionConfig() } }
            }
        } else if session == nil || session?.isNew == true, store.canConfigureNewModel {
            Button { showModel = true } label: {
                ComposerChip(title: store.newModelTitle, isActive: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Model settings")
            .sheet(isPresented: $showModel) { ModelSettingsSheet().presentationDetents([.medium, .large]) }
            .task(id: "\(store.selectedTeam?.id ?? "")/\(store.newConversationRuntime?.id ?? "")") {
                await store.loadNewModelConfig()
            }
        }

        // A Task under a Bot uses the Bot's and has none of its own to change.
        if session?.followsBot != true { ownSelection }
    }

    /// Credentials, computers and permission mode: what a conversation with no Bot above it picks.
    @ViewBuilder private var ownSelection: some View {
        Button { showPicker = true } label: {
            ComposerChip(systemImage: "person.badge.key", title: credentialsTitle, isActive: selection.count(in: .credentials) > 0)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Choose Credentials")
        .sheet(isPresented: $showPicker) { CredentialPickerSheet(selection: $selection).presentationDetents([.medium, .large]) }
        #if DEBUG
        .onAppear { if ProcessInfo.processInfo.arguments.contains("-show-iam") { showPicker = true } }
        #endif

        Button { showDevices = true } label: {
            ComposerChip(systemImage: "laptopcomputer", title: deviceTitle, isActive: selection.count(in: .devices) > 0)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Choose computers")
        .sheet(isPresented: $showDevices) { CredentialPickerSheet(selection: $selection, scope: .devices).presentationDetents([.medium, .large]) }

        Button { showModes = true } label: {
            ComposerChip(title: mode.title, isActive: mode == .bypass)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Permission mode")
        .sheet(isPresented: $showModes) { PermissionModeSheet(mode: $mode) }
        #if DEBUG
        .onAppear { if ProcessInfo.processInfo.arguments.contains("-show-modes") { showModes = true } }
        #endif
    }

    /// A new chat picks its runtime here; an open one switches it here too,
    /// where the composer's other controls are, rather than from a menu.
    @ViewBuilder
    private var runtimeChip: some View {
        if let session, !session.isNew {
            if let switchRuntime {
                Button(action: switchRuntime) {
                    ComposerChip(logo: RuntimeInstance.Provider.logo(session.agentRuntime), title: session.runtimeName(in: store), isActive: true)
                }
                .buttonStyle(.plain)
                .disabled(session.isStreaming)
                .accessibilityLabel("Switch runtime, \(session.runtimeName(in: store))")
                .task { await store.loadRuntimes() }
            }
        } else {
            Button { showRuntimes = true } label: {
                ComposerChip(logo: RuntimeInstance.Provider.logo(store.newConversationRuntime?.provider.rawValue), title: runtimeTitle, isActive: store.newConversationRuntime != nil)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Choose runtime: \(runtimeTitle)")
            .sheet(isPresented: $showRuntimes) { RuntimePickerSheet() }
            .task { await store.loadRuntimes() }
            #if DEBUG
            .onAppear { if ProcessInfo.processInfo.arguments.contains("-show-runtimes") { showRuntimes = true } }
            #endif
        }
    }

    private var runtimeTitle: String {
        guard let runtime = store.newConversationRuntime else {
            if store.selectedRuntimeUnavailable { return String(localized: "Choose runtime") }
            return store.runtimesLoaded ? String(localized: "Runtime") : String(localized: "Runtime…")
        }
        return SelectorBox.agentName(runtime)
    }

    private var deviceTitle: String {
        let n = selection.count(in: .devices)
        if selection.allDevices { return String(localized: "All computers") }
        return n == 0 ? String(localized: "Computers") : String(localized: "Computers · \(n)")
    }

    private var credentialsTitle: String {
        let n = selection.count(in: .credentials)
        if selection.allCredentials { return String(localized: "All credentials") }
        return n == 0 ? String(localized: "Credentials") : String(localized: "Credentials · \(n)")
    }
}

struct PermissionModeSheet: View {
    @Binding var mode: PermissionMode
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(PermissionMode.allCases) { option in
                    Button {
                        mode = option
                        dismiss()
                    } label: {
                        HStack(spacing: 14) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(option.title).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading)
                                Text(option.subtitle).font(.system(size: 13)).foregroundStyle(Theme.muted)
                            }
                            Spacer()
                            if option == mode {
                                LucideIcon("check").font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.heading)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                }
                .listRowBackground(Theme.surface)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Permissions")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .tint(Theme.heading)
        .presentationDetents([.height(260)])
        .presentationDragIndicator(.visible)
    }
}

extension ChatSession {
    /// The runtime's short name, as Desktop's selector shows it: a computer's
    /// runtime goes by its own name or its provider's, never "<name> in <computer>".
    func runtimeName(in store: AgentStore) -> String {
        if let runtime = runtime ?? store.runtimes.first(where: { $0.id == runtimeId }) {
            return SelectorBox.agentName(runtime)
        }
        // Gone from the list: the picker is still how the conversation moves.
        return runtimeDisplayName ?? String(localized: "Choose runtime")
    }

    var modelTitle: String {
        sessionConfig?.model.map { $0.currentLabel } ?? initialModelTitle ?? sessionConfig?.modelTitle ?? "Model"
    }
}
