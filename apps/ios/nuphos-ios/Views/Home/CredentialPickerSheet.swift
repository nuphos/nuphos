import SwiftUI

/// Picks the Credentials a new conversation may use, grouped by provider.
struct CredentialPickerSheet: View {
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Binding var selection: CredentialSelection
    var scope: CredentialScope = .credentials
    /// An integration question's providers: only the credentials that answer it are offered.
    var providers: [String]? = nil
    /// A pushed picker uses the parent sheet's Back and Done actions.
    var pushed = false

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
            .tint(Theme.toggleOn)
        } footer: {
            Text(scope == .devices ? "Includes computers added later." : "Includes credentials added later.")
        }
        .listRowBackground(Theme.surface)
    }

    var body: some View {
        Group {
            Group {
                if let catalog {
                    if catalog.isEmpty {
                        ContentUnavailableView(scope == .devices ? "No computers connected" : "No credentials connected", systemImage: symbol, description: Text(scope == .devices ? "Connect a computer to your team in Nuphos to use it here." : "Connect cloud accounts and integrations in Nuphos to use them here."))
                    } else {
                        List {
                            // An integration question picks one credential to connect: no All there.
                            if providers == nil { allSwitch(in: catalog) }
                            if !listHidden {
                                // Bulk selection lives in the list, so the toolbar keeps to close and Done.
                                Section {
                                    if selection.containsAll(in: catalog) {
                                        Button("Clear all") { selection.clearAll(scope: scope) }
                                    } else {
                                        Button("Select all") { selection.selectAll(in: catalog) }
                                    }
                                }
                                .font(.system(size: 15))
                                .listRowBackground(Theme.surface)
                            }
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
                if !pushed {
                    ToolbarItem(placement: .cancellationAction) {
                        Button { dismiss() } label: { LucideIcon("x") }.accessibilityLabel("Close")
                    }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
            }
            // Always ask the server: a connector unbound and rebound since launch
            // must not be offered under its old id.
            .task { await store.loadCredentialOptions(force: true) }
            .refreshable { await store.loadCredentialOptions(force: true) }
        }
        .inNavigationStack(!pushed)
        .tint(Theme.heading)
    }
}

/// One settings sheet for both new tasks and open conversations.
struct ComposerControls: View {
    @Environment(AgentStore.self) private var store
    @Binding var selection: CredentialSelection
    @Binding var mode: PermissionMode
    /// The open conversation; nil on the home composer (a new chat).
    var session: ChatSession?
    var onMove: (RuntimeInstance) -> Void = { _ in }
    private enum Destination: Hashable { case runtimes, model, credentials, devices }
    @State private var showSettings = false
    @State private var destination: Destination?

    private var isOpen: Bool { session?.isNew == false }
    private var config: SessionConfigState? { isOpen ? session?.sessionConfig : store.newModelConfig }
    private var hasModel: Bool {
        isOpen ? session?.isNativeRuntime == true && session?.sessionConfig?.status != .unsupported : store.canConfigureNewModel
    }
    private var ownsSelection: Bool { session?.followsBot != true }

    var body: some View {
        Button { showSettings = true } label: {
            ComposerChip(logo: RuntimeInstance.Provider.logo(isOpen ? session?.agentRuntime : store.newConversationRuntime?.provider.rawValue), title: summary, isActive: true)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Composer settings")
        .accessibilityValue(summary)
        .sheet(isPresented: $showSettings, onDismiss: { destination = nil }) {
            NavigationStack {
                ScrollView {
                    settings
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                }
                .background(Theme.canvas)
                .navigationTitle("Composer settings")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button { showSettings = false } label: { LucideIcon("x") }.accessibilityLabel("Close")
                    }
                }
                .navigationDestination(item: $destination) { page in
                    picker(page)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { showSettings = false }
                            }
                        }
                }
            }
            .tint(Theme.heading)
            .presentationDetents(destination == nil ? [.height(settingsHeight), .large] : [.large])
            .presentationDragIndicator(.visible)
        }
        .task { await store.loadRuntimes() }
        .task(id: session?.sessionId) {
            guard let session, isOpen, hasModel else { return }
            while !Task.isCancelled {
                await session.refreshSessionConfig()
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
            }
        }
        .task(id: "\(store.selectedTeam?.id ?? "")/\(store.newConversationRuntime?.id ?? "")") {
            if !isOpen, store.canConfigureNewModel { await store.loadNewModelConfig() }
        }
        .onChange(of: session?.isStreaming) { _, streaming in
            if streaming == false, isOpen, hasModel, let session { Task { await session.refreshSessionConfig() } }
        }
    }

    private var options: [SessionConfigState.Option] {
        hasModel ? (config?.options ?? []).filter { $0.kind != .model } : []
    }

    /// Allow for the navigation bar and padding as well as the visible rows.
    private var settingsHeight: CGFloat {
        let rows = 1 + (hasModel ? 1 : 0) + options.count + (ownsSelection ? 3 : 0)
        return 92 + CGFloat(rows) * 44
    }

    @ViewBuilder
    private func picker(_ page: Destination) -> some View {
        switch page {
        case .runtimes:
            RuntimePicker(session: isOpen ? session : nil, onMove: { runtime in
                showSettings = false
                onMove(runtime)
            }, detent: .constant(.large), pushed: true)
        case .model:
            ModelSettingsSheet(session: isOpen ? session : nil, pushed: true)
        case .credentials, .devices:
            CredentialPickerSheet(selection: $selection, scope: page == .devices ? .devices : .credentials, pushed: true)
        }
    }

    private var settings: some View {
        VStack(spacing: 0) {
            row("Runtime", value: runtimeTitle, page: .runtimes)
                .disabled(session?.isStreaming == true)
            if hasModel {
                row("Model", value: modelTitle, page: .model)
                ForEach(options) { option in
                    optionRow(option)
                }
            }
            if ownsSelection {
                HStack {
                    Text("Permissions").font(.system(size: 15)).foregroundStyle(Theme.heading)
                    Spacer(minLength: 12)
                    Picker("Permissions", selection: $mode) {
                        ForEach(PermissionMode.allCases) { Text($0.title).tag($0) }
                    }
                    .labelsHidden()
                    .tint(Theme.muted)
                }
                .padding(.horizontal, 16).frame(minHeight: 44)
                row("Credentials", value: credentialsTitle, page: .credentials)
                row("Computers", value: deviceTitle, page: .devices)
            }
        }
        .padding(.vertical, 6)
    }

    /// Effort and fast: the choices the runtime reports, set in place.
    private func optionRow(_ option: SessionConfigState.Option) -> some View {
        let saving = session?.sessionConfigSaving ?? store.newModelSaving
        let locked = !(config?.isEditable ?? false) || saving || (isOpen && session?.ownsChat != true)
        return HStack {
            Text(option.name).font(.system(size: 15)).foregroundStyle(Theme.heading)
            Spacer(minLength: 12)
            Picker(option.name, selection: Binding(
                get: { (isOpen ? session?.pendingModelSettings[option.id] : nil) ?? option.currentValue },
                set: { value in
                    Task {
                        if isOpen, let session { await session.setSessionConfig(configId: option.id, value: value) }
                        else { await store.setNewModelConfig(configId: option.id, value: value) }
                    }
                }
            )) {
                ForEach(option.choices) { Text($0.name).tag($0.value) }
            }
            .labelsHidden()
            .tint(Theme.muted)
            .disabled(locked)
        }
        .padding(.horizontal, 16).frame(minHeight: 44)
    }

    private func row(_ title: String, value: String, page: Destination) -> some View {
        Button { destination = page } label: {
            HStack(spacing: 8) {
                Text(LocalizedStringKey(title)).font(.system(size: 15)).foregroundStyle(Theme.heading)
                Spacer(minLength: 12)
                Text(value).font(.system(size: 15)).foregroundStyle(Theme.muted).lineLimit(1)
                LucideIcon("chevron-right", size: 12).foregroundStyle(Theme.muted)
            }
            .padding(.horizontal, 16).frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("composer.setting.\(title)")
    }

    /// What the chip shows: the runtime, and the model once there is one.
    private var summary: String {
        hasModel && !modelTitle.isEmpty ? "\(runtimeTitle) · \(modelTitle)" : runtimeTitle
    }

    private var modelTitle: String { if let session, isOpen { session.modelTitle } else { store.newModelTitle } }

    private var runtimeTitle: String {
        if let session, isOpen { return session.runtimeName(in: store) }
        guard let runtime = store.newConversationRuntime else {
            if store.selectedRuntimeUnavailable { return String(localized: "Choose runtime") }
            return store.runtimesLoaded ? String(localized: "Runtime") : String(localized: "Runtime…")
        }
        return SelectorBox.agentName(runtime)
    }

    private var deviceTitle: String {
        let n = selection.count(in: .devices)
        if selection.allDevices { return String(localized: "All computers") }
        return n == 0 ? String(localized: "None") : "\(n)"
    }

    private var credentialsTitle: String {
        let n = selection.count(in: .credentials)
        if selection.allCredentials { return String(localized: "All credentials") }
        return n == 0 ? String(localized: "None") : "\(n)"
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
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { LucideIcon("x") }.accessibilityLabel("Close")
                }
            }
        }
        .tint(Theme.heading)
        .presentationDetents([.height(260)])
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
