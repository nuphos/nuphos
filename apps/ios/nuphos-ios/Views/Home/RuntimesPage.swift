import SwiftUI

/// The team's runtimes, like Desktop's Runtimes page: each Box, computer or
/// the Cloud with its live load, then its runtimes with their usage. A row
/// opens that runtime's page, its sign-in, or how to sign it in elsewhere.
struct RuntimesPage: View {
    @Environment(AgentStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    /// The computer whose screen a link asked for; cleared once it opens.
    private let linkedDeviceId: Binding<String?>
    /// A computer's own desktop, opened from its box.
    @State private var showSetup = false
    @State private var showWorkspaceSetup = false
    @State private var desktop: DesktopSession?
    /// The computer a runtime is being added to, with the runtimes it already has.
    @State private var adding: NewRuntimeTarget?
    /// The Box its owner asked to delete, until they confirm.
    @State private var deleting: AgentDevice?
    @State private var deleteFailure: String?
    /// Each computer's software by device, for its header's chip and its sheet.
    @State private var updates: [String: ComputerUpdate.Status.Update] = [:]
    /// The computers Nuphos restarts on for an Update asked here, by device.
    @State private var restarts: [String: ComputerUpdate.Restart] = [:]
    /// The computer whose software sheet is open.
    @State private var software: SoftwareTarget?

    init(linkedDeviceId: Binding<String?> = .constant(nil)) {
        self.linkedDeviceId = linkedDeviceId
    }

    struct SoftwareTarget: Identifiable {
        let deviceId: String
        /// Any runtime on the computer: each reports the same host.
        let runtimeId: String
        var id: String { deviceId }
    }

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

    /// Every runtime on a computer, with the signed-out ones its box leaves out: New runtime signs those in.
    private func runtimes(on device: AgentDevice) -> [RuntimeInstance] {
        store.runtimes.filter { $0.local?.deviceId == device.deviceId }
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
        .sheet(item: $software) { target in
            if let team = store.selectedTeam {
                ComputerSoftwareSheet(team: team, deviceId: target.deviceId, runtimeId: target.runtimeId,
                                      update: $updates[target.deviceId], restart: $restarts[target.deviceId])
                    .environment(store)
            }
        }
        .task(id: softwareKey) { await loadUpdates() }
        // An update shows in the status, read again until it is back, whether its sheet is open or not.
        .task(id: cliUpdates + restarts.keys.sorted()) {
            guard !cliUpdates.isEmpty || !restarts.isEmpty else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                await loadUpdates()
                let underway = ComputerUpdate.restarting(restarts, updates: updates)
                // Nuphos came back, maybe with new models.
                if underway.count < restarts.count { Task { await store.loadRuntimes() } }
                restarts = underway
            }
        }
        .desktop($desktop)
        // Waits for a device list read with this page open, which names only the computers this viewer may
        // open: a list kept from before may be out of date.
        .onChange(of: store.agentDevicesReads) { _, _ in
            guard let deviceId = linkedDeviceId.wrappedValue, let team = store.selectedTeam else { return }
            // An offline computer stays on the list; its screen must not open by itself later.
            linkedDeviceId.wrappedValue = nil
            guard let runtimeId = store.agentDevices.first(where: { $0.deviceId == deviceId })?.desktopRuntimeId else { return }
            desktop = .computer(teamId: team.id, runtimeId: runtimeId, token: store.token)
        }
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
            async let versions: Void = loadUpdates()
            _ = await (agents, quotas, devices, versions)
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
                    SelectorBoxHeader(box: box, current: false, expanded: true, metricsUnavailable: store.agentDevicesError, showsChevron: false,
                                      accessory: AnyView(menu(box)), compact: true,
                                      statusAccessory: AnyView(softwareChip(box)))
                        .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 4, trailing: 12))
                    #if os(iOS) && !NUPHOS_SHARE_EXTENSION
                    // This iPhone's own state and Stop, above its runtimes as a Box's are.
                    if box.id == thisIPhoneBox?.id { ThisIPhoneRows() }
                    #endif
                    if let device = box.device, let state = device.box?.state, NewBox.stateLabel(state) != nil {
                        BoxStateRow(device: device, state: state)
                            .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20))
                    }
                    // This iPhone's runtimes, and their sign-in, come after Use this iPhone: until it is
                    // on and online they could not answer, so they stay out of sight.
                    if !waitsForThisIPhone(box) {
                        ForEach(box.agents) { runtime in
                            NavigationLink {
                                RuntimeDestination(runtime: runtime).environment(store)
                            } label: {
                                SelectorAgentRow(runtime: runtime, quota: store.quotas[runtime.id], selected: false, updating: updating(runtime, in: box), compact: true)
                            }
                            .navigationLinkIndicatorVisibility(.hidden)
                            .listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 4, trailing: 20))
                        }
                        if box.agents.isEmpty, let device = box.device, device.box == nil, !device.canAddRuntime {
                            Text("No runtime yet. Install Claude Code or Codex on \(device.label) and sign in.")
                                .font(.system(size: 13)).foregroundStyle(Theme.muted)
                                .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20))
                        }
                    }
                }
                .listRowBackground(Theme.surface)
            }
        }
        .listSectionSpacing(12)
        .contentMargins(.top, 4, for: .scrollContent)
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

    /// The computers whose software can be read, by any of their runtimes.
    private var softwareTargets: [SoftwareTarget] {
        store.agentDevices.compactMap { device in
            guard let runtime = runtimes(on: device).first else { return nil }
            return SoftwareTarget(deviceId: device.deviceId, runtimeId: runtime.id)
        }
    }

    /// Read again when a computer's runtimes change.
    private var softwareKey: String {
        "\(store.selectedTeam?.id ?? "")|" + softwareTargets.map(\.runtimeId).joined(separator: ",")
    }

    /// The CLIs updating on their own, by computer.
    private var cliUpdates: [String] { ComputerUpdate.updating(updates, on: softwareTargets.map(\.deviceId)) }

    private func loadUpdates() async {
        guard let team = store.selectedTeam else { return }
        let token = store.token
        await withTaskGroup(of: (String, ComputerUpdate.Status?).self) { group in
            for target in softwareTargets {
                group.addTask {
                    let status: ComputerUpdate.Status? = try? await WorkspaceAPI.request(
                        ComputerUpdate.path(teamId: team.id, runtimeId: target.runtimeId) + "/status", token: token)
                    return (target.deviceId, status)
                }
            }
            // A failed or cancelled read, or a computer away, keeps what was last read, as the sheet does.
            for await (deviceId, status) in group {
                if let update = status?.runtimeUpdate { updates[deviceId] = update }
            }
        }
    }

    /// A runtime whose CLI, or the Nuphos on its computer, is restarting for an update.
    private func updating(_ runtime: RuntimeInstance, in box: SelectorBox) -> Bool {
        guard let device = box.device else { return false }
        return restarts[device.deviceId] != nil || device.running && ComputerUpdate.updating(updates[device.deviceId])?.id == runtime.provider.rawValue
    }

    /// A computer's software, once its host reported it: Update while anything is outdated,
    /// Updating… while it runs, nothing otherwise (the actions menu opens it).
    @ViewBuilder private func softwareChip(_ box: SelectorBox) -> some View {
        if let target = softwareTargets.first(where: { "device:\($0.deviceId)" == box.id }),
           let update = updates[target.deviceId],
           restarts[target.deviceId] != nil
            || box.device?.running == true && (ComputerUpdate.updating(update) != nil || ComputerUpdate.outdated(update)) {
            Button { software = target } label: {
                if restarts[target.deviceId] != nil || ComputerUpdate.updating(update) != nil {
                    HStack(spacing: 4) {
                        ProgressView().controlSize(.mini).tint(Theme.muted)
                        Text("Updating…")
                    }
                    .modifier(SoftwareChip(tint: Theme.muted))
                } else {
                    HStack(spacing: 6) {
                        LucideIcon("rotate-cw").font(.system(size: 11))
                        Text("Update")
                    }
                    .modifier(SoftwareChip(tint: Theme.link))
                }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("software-\(box.id)")
        }
    }

    /// The computer's own actions, in its header's menu; no menu when it would be empty.
    @ViewBuilder private func actions(_ box: SelectorBox) -> some View {
        if let device = box.device {
            // The backend names it only for a computer the viewer may open; it needs no runtime.
            let desktopRuntimeId = waitsForThisIPhone(box) ? nil : device.desktopRuntimeId
            // Adding a runtime configures the computer, so it is for its managers, exactly as Desktop's + is.
            let addsRuntime = device.canAddRuntime && !waitsForThisIPhone(box)
            let deletable = NewBox.deletable(isBox: device.box != nil, canDelete: device.canDelete, access: device.access)
            // Software has no chevron on the row, so the menu leads there instead.
            let softwareTarget = softwareTargets.first(where: { "device:\($0.deviceId)" == box.id })
            if desktopRuntimeId != nil || addsRuntime || deletable || softwareTarget != nil {
                Menu {
                    if let softwareTarget {
                        Button { software = softwareTarget } label: { Label("Software", systemImage: "cpu") }
                            .accessibilityIdentifier("software-menu-\(box.id)")
                    }
                    if let desktopRuntimeId, let team = store.selectedTeam {
                        Button {
                            desktop = .computer(teamId: team.id, runtimeId: desktopRuntimeId, token: store.token)
                        } label: { Label("Open computer desktop", image: "lucide-monitor") }
                        .accessibilityIdentifier("desktop-\(box.id)")
                    }
                    if addsRuntime {
                        Button { adding = .init(device: device, existing: runtimes(on: device)) } label: {
                            Label("New runtime", image: "lucide-plus")
                        }
                        .accessibilityIdentifier("new-runtime-\(box.id)")
                    }
                    if deletable {
                        Divider()
                        Button(role: .destructive) { deleting = device } label: {
                            Label("Delete computer", image: "lucide-trash-2")
                        }
                        .accessibilityIdentifier("delete-\(box.id)")
                    }
                } label: {
                    LucideIcon("ellipsis").foregroundStyle(Theme.muted).frame(width: 36, height: 28).contentShape(.rect)
                }
                // Restarting Nuphos stops everything on the computer: nothing else starts meanwhile.
                .disabled(restarts[device.deviceId] != nil)
                .accessibilityLabel("Computer actions")
                .accessibilityIdentifier("actions-\(box.id)")
            }
        }
    }

    /// The page renders with every load reading, every few seconds, and an open menu that is built again
    /// drops the tap being made on it: this one is built again only when what it offers can change.
    private func menu(_ box: SelectorBox) -> some View {
        Steady(device: box.device?.withoutMetrics, agents: box.device.map(runtimes(on:)) ?? [], waits: waitsForThisIPhone(box),
               restarting: box.device.map { restarts[$0.deviceId] != nil } ?? false, menu: actions(box))
            .equatable()
    }

    /// The menu comes built, so that nothing read to build it, such as the computers, renders this view.
    private struct Steady<Menu: View>: View, Equatable {
        let device: AgentDevice?
        let agents: [RuntimeInstance]
        let waits: Bool
        let restarting: Bool
        let menu: Menu
        var body: some View { menu }
        static func == (old: Self, new: Self) -> Bool {
            old.device == new.device && old.agents == new.agents && old.waits == new.waits && old.restarting == new.restarting
        }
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
            let device = runtime.local.flatMap { local in store.agentDevices.first { $0.deviceId == local.deviceId } }
            if runtime.tier == .cloud, team.isAdministrator {
                AgentDetailView(team: team, runtime: runtime)
            } else if SelectorBox.canSignIn(local: runtime.local != nil, device: device, administrator: team.isAdministrator) {
                AgentSetupView(
                    team: team, runtime: runtime, selectOnCompletion: false,
                    canRemove: SelectorBox.canRemove(runtime, device: device))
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
/// (`POST /agent/devices/:id/resume`), refused by the plan as a create is.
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
            if NewBox.resumable(state: state) {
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

/// The header's Update chip: a small tinted capsule with a full-height target.
private struct SoftwareChip: ViewModifier {
    let tint: Color

    func body(content: Content) -> some View {
        content
            .font(.system(size: 12, weight: .medium)).foregroundStyle(tint).lineLimit(1)
            .padding(.vertical, 4)
            .contentShape(.rect)
            .fixedSize()
    }
}
