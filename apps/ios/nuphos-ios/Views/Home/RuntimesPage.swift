import SwiftUI

/// The team's runtimes, like Desktop's Runtimes page: each Box, computer or
/// the Cloud with its live load, then its runtimes with their usage. A row
/// opens that runtime's page, its sign-in, or how to sign it in elsewhere.
struct RuntimesPage: View {
    @Environment(AgentStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    /// A computer's own desktop, opened from its box.
    @State private var showSetup = false
    @State private var showWorkspaceSetup = false
    @State private var desktop: DesktopSession?
    /// The computer a runtime is being added to, with the runtimes it already has.
    @State private var adding: NewRuntimeTarget?
    /// The Box its owner asked to delete, until they confirm.
    @State private var deleting: AgentDevice?
    @State private var deleteFailure: String?

    struct NewRuntimeTarget: Identifiable {
        let device: AgentDevice
        let existing: [RuntimeInstance]
        var id: String { device.deviceId }
    }

    /// Like Desktop's Computers page, every computer is listed, one with no runtimes too.
    private var boxes: [SelectorBox] {
        let grouped = SelectorBox.grouped(store.runtimes, devices: store.agentDevices)
        let empty = store.agentDevices.filter { device in !grouped.contains { $0.id == "device:\(device.deviceId)" } }
        return grouped + empty.map { SelectorBox(id: "device:\($0.deviceId)", label: $0.label, device: $0, agents: []) }
    }

    var body: some View {
        // Pushed views do not inherit the store here, so they are handed this one.
        let store = store
        return Group {
            if store.phase == .loaded, store.selectedTeam == nil {
                SetupEmptyState(title: "No team yet", message: "Create or join a team before connecting a computer.", actionTitle: "Set up a team") { showWorkspaceSetup = true }
            } else if !store.runtimesLoaded, let error = store.runtimesError {
                ContentUnavailableView {
                    Label("Couldn't load runtimes", image: "lucide-wifi-off")
                } description: { Text(error) } actions: {
                    Button("Try again") { Task { await store.loadRuntimes() } }.buttonStyle(.bordered)
                }
            } else if !store.runtimesLoaded {
                ProgressView().tint(Theme.muted)
            } else if boxes.isEmpty, !thisIPhoneAvailable {
                SetupEmptyState(title: "Connect your first runtime", message: "Connect a computer so your Bots and tasks have a place to work.", actionTitle: "Set up a computer") { showSetup = true }
                    // Home shows the same empty state underneath; this one is the page's own.
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("runtimes-empty")
            } else { list }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.canvas)
        // Full screen even where wide: beside this list, the list itself would be put away.
        .sheet(isPresented: $showSetup) { RuntimeSetupGuide().environment(store) }
        .sheet(isPresented: $showWorkspaceSetup) { WorkspaceSetupSheet() }
        .sheet(item: $adding) { target in
            if let team = store.selectedTeam {
                NewRuntimeSheet(team: team, device: target.device, existing: target.existing)
                    .environment(store)
            }
        }
        .desktop($desktop)
        .environment(\.desktopBeside, nil)
        .task(id: store.selectedTeam?.id) {
            if store.teams.isEmpty { await store.loadTeams() }
            async let agents: Void = store.loadRuntimes()
            async let quotas: Void = store.loadQuotas()
            _ = await (agents, quotas)
        }
        .task(id: "\(store.selectedTeam?.id ?? ""): \(scenePhase == .active)") {
            guard scenePhase == .active else { return }
            await store.pollAgentDevices()
        }
        // Desktop's Add computer, beside the list as well as in its empty state.
        .toolbar {
            if store.selectedTeam != nil {
                ToolbarItem(placement: .primaryAction) {
                    Button { showSetup = true } label: { LucideIcon("plus") }.accessibilityLabel("Add computer")
                }
            }
        }
        // Desktop's confirmation (`removal`), word for word.
        .alert(
            "Delete \(deleting?.label ?? "")?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            presenting: deleting
        ) { device in
            Button("Delete computer", role: .destructive) { Task { await delete(device) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("This permanently deletes the computer, its files and its runtimes' sign-ins, and stops tasks running on it. Your task history stays in Nuphos.")
        }
        .alert(
            "Could not delete computer",
            isPresented: Binding(get: { deleteFailure != nil }, set: { if !$0 { deleteFailure = nil } }),
            presenting: deleteFailure
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { Text($0) }
        // A Box's runtimes join once it is up, and leave when it pauses: read them again then.
        .onChange(of: store.agentDevices.map { $0.box?.state ?? "" }) { _, _ in
            Task { await store.loadRuntimes() }
        }
        .refreshable {
            async let agents: Void = store.loadRuntimes()
            async let quotas: Void = store.loadQuotas()
            async let devices: Void = store.loadAgentDevices()
            _ = await (agents, quotas, devices)
        }
    }

    /// This build has the in-app runtime, so this iPhone can be used as a computer (#6335).
    private var thisIPhoneAvailable: Bool {
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        ThisIPhone.offered
        #else
        false
        #endif
    }

    private func delete(_ device: AgentDevice) async {
        guard let team = store.selectedTeam else { return }
        do {
            _ = try await AgentChatAPI.send(
                "DELETE", NewBox.deletePath(deviceId: device.deviceId), query: [URLQueryItem(name: "teamId", value: team.id)],
                token: store.token, body: JSONValue?.none, timeout: 60)
            async let devices: Void = store.loadAgentDevices()
            async let runtimes: Void = store.loadRuntimes()
            _ = await (devices, runtimes)
        } catch {
            deleteFailure = error.localizedDescription
        }
    }

    private var list: some View {
        List {
            #if os(iOS) && !NUPHOS_SHARE_EXTENSION
            // Until Nuphos lists this iPhone as a computer, its rows stand under a heading of their own.
            if ThisIPhone.offered, thisIPhoneBox == nil {
                Section {
                    ThisIPhoneHeader().listRowInsets(EdgeInsets(top: 16, leading: 20, bottom: 16, trailing: 20))
                    ThisIPhoneRows()
                }
                .listRowBackground(Theme.surface)
            }
            #endif
            ForEach(orderedBoxes) { box in
                Section {
                    SelectorBoxHeader(box: box, current: false, expanded: true, metricsUnavailable: store.agentDevicesError, showsChevron: false)
                        .listRowInsets(EdgeInsets(top: 16, leading: 20, bottom: 16, trailing: 20))
                    #if os(iOS) && !NUPHOS_SHARE_EXTENSION
                    // This iPhone's own state and Stop, above its runtimes as a Box's are.
                    if box.id == thisIPhoneBox?.id { ThisIPhoneRows() }
                    #endif
                    if let device = box.device, let state = device.box?.state, NewBox.stateLabel(state) != nil {
                        BoxStateRow(device: device, state: state)
                            .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                    }
                    // This iPhone's runtimes, and their sign-in, come after Use this iPhone: until it is
                    // on and online they could not answer, so they stay out of sight.
                    if !waitsForThisIPhone(box) {
                        // The backend names it only for a computer the viewer may open; it needs no runtime.
                        if let runtimeId = box.device?.desktopRuntimeId, let team = store.selectedTeam {
                            Button {
                                desktop = .computer(teamId: team.id, runtimeId: runtimeId, token: store.token)
                            } label: {
                                Label { Text("Open computer desktop") } icon: { LucideIcon("monitor") }
                                    .font(.system(size: 15)).foregroundStyle(Theme.heading)
                            }
                            .accessibilityIdentifier("desktop-\(box.id)")
                            .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                        }
                        ForEach(box.agents) { runtime in
                            NavigationLink {
                                RuntimeDestination(runtime: runtime).environment(store)
                            } label: {
                                SelectorAgentRow(runtime: runtime, quota: store.quotas[runtime.id], selected: false)
                            }
                            .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                        }
                        // A Box's versions, and its Update for those who may run it (#6794).
                        if let device = box.device, let state = device.box, let runtime = box.agents.first, let team = store.selectedTeam {
                            NavigationLink {
                                BoxVersionsView(team: team, deviceId: device.deviceId, runtimeId: runtime.id).environment(store)
                            } label: {
                                HStack {
                                    Label { Text("Versions and updates") } icon: { LucideIcon("rotate-cw") }
                                        .font(.system(size: 15)).foregroundStyle(Theme.heading)
                                    if state.updateStartedAt != nil {
                                        Spacer()
                                        ProgressView().controlSize(.small).tint(Theme.muted)
                                    }
                                }
                            }
                            .accessibilityIdentifier("versions-\(box.id)")
                            .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                        }
                        // Adding a runtime configures the computer, so it is for its managers,
                        // exactly as Desktop's + is (canAddRuntime).
                        if let device = box.device, device.canAddRuntime {
                            Button {
                                adding = .init(device: device, existing: box.agents)
                            } label: {
                                Label { Text("New runtime") } icon: { LucideIcon("plus") }
                                    .font(.system(size: 15)).foregroundStyle(Theme.heading)
                            }
                            .accessibilityIdentifier("new-runtime-\(box.id)")
                            .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                        } else if box.agents.isEmpty, let device = box.device, device.box == nil {
                            Text(device.access == "use"
                                ? "No runtime yet. Ask its owner to add one."
                                : "No runtime yet. Install Claude Code or Codex on \(device.label) and sign in.")
                                .font(.system(size: 13)).foregroundStyle(Theme.muted)
                                .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                        }
                    }
                    if let device = box.device, NewBox.deletable(isBox: device.box != nil, access: device.access) {
                        Button(role: .destructive) { deleting = device } label: {
                            Label { Text("Delete computer") } icon: { LucideIcon("trash-2") }
                                .font(.system(size: 15)).foregroundStyle(Theme.attention)
                        }
                        .accessibilityIdentifier("delete-\(box.id)")
                        .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                    }
                }
                .listRowBackground(Theme.surface)
            }
        }
        .listSectionSpacing(20)
        .listRowSeparator(.hidden)
        .scrollContentBackground(.hidden)
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        // Nuphos lists this iPhone, or shows it offline, once it starts or stops here.
        .onChange(of: ThisIPhone.shared.online) { _, _ in
            Task {
                async let devices: Void = store.loadAgentDevices()
                async let runtimes: Void = store.loadRuntimes()
                _ = await (devices, runtimes)
            }
        }
        #endif
    }

    /// This iPhone's computer, once Nuphos lists it.
    private var thisIPhoneBox: SelectorBox? {
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        guard ThisIPhone.offered, let deviceId = ThisIPhone.shared.state.deviceId else { return nil }
        return boxes.first { $0.device?.deviceId == deviceId }
        #else
        nil
        #endif
    }

    /// This iPhone's computer while it is not running here: only Use this iPhone leads on from it.
    private func waitsForThisIPhone(_ box: SelectorBox) -> Bool {
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        box.id == thisIPhoneBox?.id && !ThisIPhone.shared.online
        #else
        false
        #endif
    }

    /// This iPhone's computer first, since it is the one this page controls.
    private var orderedBoxes: [SelectorBox] {
        guard let mine = thisIPhoneBox else { return boxes }
        return [mine] + boxes.filter { $0.id != mine.id }
    }
}

/// Where a runtime row leads: its own page, its sign-in, or how to sign it in elsewhere.
/// A view of its own, so it reads the store where it is shown.
private struct RuntimeDestination: View {
    @Environment(AgentStore.self) private var store
    let runtime: RuntimeInstance

    var body: some View {
        if let team = store.selectedTeam {
            if runtime.tier == .cloud, team.isAdministrator {
                AgentDetailView(team: team, runtime: runtime)
            } else if SelectorBox.grouped(store.runtimes, devices: store.agentDevices)
                .first(where: { $0.agents.contains(runtime) })?.canSignIn(runtime, administrator: team.isAdministrator) == true {
                AgentSetupView(team: team, runtime: runtime, selectOnCompletion: false)
            } else {
                AgentSignInInstructions(runtime: runtime, teammate: runtime.local.map { $0.ownerUserId != store.userId } ?? false)
            }
        }
    }
}

struct AgentSignInInstructions: View {
    let runtime: RuntimeInstance
    /// A teammate's computer: only its owner can sign it in.
    var teammate = false

    var body: some View {
        List {
            VStack(spacing: 12) {
                BrandLogo(name: RuntimeInstance.Provider.logo(runtime.provider.rawValue), size: 56)
                Text(title).font(.title3.weight(.semibold))
                Text(RuntimeInstance.Provider.detail(runtime.provider.rawValue, instance: runtime.label)).font(.subheadline).foregroundStyle(Theme.muted)
                Text(steps)
                    .font(.subheadline).foregroundStyle(Theme.body).multilineTextAlignment(.center)
            }.frame(maxWidth: .infinity).padding(.vertical, 16).listRowBackground(Color.clear)
        }.listRowSeparator(.hidden)
        .scrollContentBackground(.hidden).background(Theme.canvas).navigationTitle("Sign in").navigationBarTitleDisplayMode(.inline)
    }

    private var title: String {
        guard let local = runtime.local else { return String(localized: "Ask an administrator to sign in") }
        return teammate ? String(localized: "Ask its owner to sign in") : String(localized: "Sign in on \(local.deviceLabel)")
    }

    /// The Runtimes page signs a runtime in from this app as well as from Nuphos on a computer.
    var steps: String {
        guard let local = runtime.local else {
            return String(localized: "A team administrator can sign it in from the Runtimes page.")
        }
        return teammate
            ? String(localized: "\(local.deviceLabel) belongs to a teammate, so only they can sign it in. Ask them to choose Sign in for this runtime on the Runtimes page.")
            : String(localized: "Choose Sign in for this runtime on the Runtimes page, here or in Nuphos on \(local.deviceLabel).")
    }
}

/// Desktop's Box badge, for a Box that is not running, and its Resume for a paused one
/// (`POST /agent/devices/:id/box/resume`), refused by the plan as a create is.
private struct BoxStateRow: View {
    @Environment(AgentStore.self) private var store
    let device: AgentDevice
    let state: String
    @State private var resuming = false
    @State private var failure: NewBox.Failure?

    var body: some View {
        HStack(spacing: 12) {
            if state == "creating" || state == "connecting" { ProgressView().controlSize(.small).tint(Theme.muted) }
            if let label = NewBox.stateLabel(state) { Text(label).font(.system(size: 13)).foregroundStyle(Theme.muted) }
            Spacer(minLength: 0)
            if NewBox.resumable(state: state, access: device.access) {
                Button(resuming ? "Resuming…" : "Resume") { Task { await resume() } }
                    .buttonStyle(.bordered).controlSize(.small).disabled(resuming)
            }
        }
        .alert(
            failure?.plan == true ? "Choose a computer plan" : "Could not resume computer",
            isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
            presenting: failure
        ) { _ in
            Button("Not now", role: .cancel) {}
        } message: { failure in
            Text(failure.plan ? "\(failure.message)\n\n\(String(localized: "Choose a plan in Nuphos on your computer."))" : failure.message)
        }
    }

    private func resume() async {
        guard let team = store.selectedTeam else { return }
        resuming = true
        defer { resuming = false }
        do {
            _ = try await AgentChatAPI.send(
                "POST", NewBox.resumePath(deviceId: device.deviceId), query: [URLQueryItem(name: "teamId", value: team.id)],
                token: store.token, body: JSONValue?.none, timeout: 60)
            await store.loadAgentDevices()
        } catch AgentChatAPI.Conflict.other(let code, let message, _) {
            failure = .init(code: code, message: message)
        } catch {
            failure = .init(code: nil, message: error.localizedDescription)
        }
    }
}
