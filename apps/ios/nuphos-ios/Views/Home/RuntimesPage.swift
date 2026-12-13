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
    /// Each Box's software by device, for its header's chip and its sheet.
    @State private var updates: [String: BoxUpdate.Status.Update] = [:]
    /// The Box whose software sheet is open.
    @State private var software: SoftwareTarget?
    /// The person's computer whose software sheet is open.
    @State private var computer: ComputerTarget?
    /// The Restarts of Nuphos Desktop asked for here, by device, until each computer is back.
    @State private var restarts: [String: BoxUpdate.Restart] = [:]

    struct ComputerTarget: Identifiable {
        let id: String
    }

    struct SoftwareTarget: Identifiable {
        let deviceId: String
        /// Any runtime on the Box: each reports the same host.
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
                BoxSoftwareSheet(team: team, deviceId: target.deviceId, runtimeId: target.runtimeId, update: $updates[target.deviceId])
                    .environment(store)
            }
        }
        .sheet(item: $computer) { target in
            if let team = store.selectedTeam {
                ComputerSoftwareSheet(team: team, deviceId: target.id, restart: $restarts[target.id])
                    .environment(store)
            }
        }
        .task(id: softwareKey) { await loadUpdates() }
        // A CLI's own update shows in its status, read again until it is back, whether its sheet is open or not.
        .task(id: cliUpdates) {
            guard !cliUpdates.isEmpty else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                await loadUpdates()
            }
        }
        // A Restart ends when its computer reports on a new connection, or it did not come back in 5 minutes.
        .onChange(of: store.agentDevices.map { "\($0.deviceId) \($0.online == true) \($0.lastSeenAt ?? "")" }) { _, _ in
            restarts = restarts.filter { deviceId, restart in
                guard let device = store.agentDevices.first(where: { $0.deviceId == deviceId }) else { return false }
                return !BoxUpdate.back(restart, online: device.online, lastSeenAt: device.lastSeenAt)
            }
        }
        .task(id: restarts.filter { !$0.value.timedOut }.keys.sorted()) {
            guard let next = restarts.filter({ !$0.value.timedOut }).min(by: { $0.value.startedAt < $1.value.startedAt }) else { return }
            try? await Task.sleep(for: .seconds(max(0, next.value.startedAt.addingTimeInterval(BoxUpdate.restartTimeout).timeIntervalSinceNow)))
            if !Task.isCancelled { restarts[next.key]?.timedOut = true }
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
                                      accessory: AnyView(HStack(spacing: 4) { softwareChip(box); actions(box) }))
                        .listRowInsets(EdgeInsets(top: 16, leading: 20, bottom: 16, trailing: 12))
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
                        ForEach(box.agents) { runtime in
                            NavigationLink {
                                RuntimeDestination(runtime: runtime).environment(store)
                            } label: {
                                SelectorAgentRow(runtime: runtime, quota: store.quotas[runtime.id], selected: false, updating: updating(runtime, in: box))
                            }
                            .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                        }
                        if box.agents.isEmpty, let device = box.device, device.box == nil, !device.canAddRuntime {
                            Text(device.access == "use"
                                ? "No runtime yet. Ask its owner to add one."
                                : "No runtime yet. Install Claude Code or Codex on \(device.label) and sign in.")
                                .font(.system(size: 13)).foregroundStyle(Theme.muted)
                                .listRowInsets(EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20))
                        }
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

    /// The Boxes whose software can be read, by any of their runtimes.
    private var softwareTargets: [SoftwareTarget] {
        boxes.compactMap { box in
            guard let device = box.device, device.box != nil, let runtime = box.agents.first else { return nil }
            return SoftwareTarget(deviceId: device.deviceId, runtimeId: runtime.id)
        }
    }

    /// Read again when a Box's runtimes change or its restart begins or ends.
    private var softwareKey: String {
        "\(store.selectedTeam?.id ?? "")|" + softwareTargets.map { target in
            "\(target.runtimeId)\(store.agentDevices.first { $0.deviceId == target.deviceId }?.box?.updateStartedAt ?? "")"
        }.joined(separator: ",")
    }

    /// The CLIs updating on their own, by Box.
    private var cliUpdates: [String] { BoxUpdate.updating(updates, on: softwareTargets.map(\.deviceId)) }

    private func loadUpdates() async {
        guard let team = store.selectedTeam else { return }
        let token = store.token
        await withTaskGroup(of: (String, BoxUpdate.Status?).self) { group in
            for target in softwareTargets {
                group.addTask {
                    let status: BoxUpdate.Status? = try? await WorkspaceAPI.request(
                        BoxUpdate.path(teamId: team.id, runtimeId: target.runtimeId) + "/status", token: token)
                    return (target.deviceId, status)
                }
            }
            // A failed or cancelled read keeps what was last read, as the sheet does.
            for await (deviceId, status) in group where status != nil { updates[deviceId] = status?.runtimeUpdate }
        }
    }

    /// A runtime whose CLI, or the Nuphos on its computer, is restarting for an update.
    private func updating(_ runtime: RuntimeInstance, in box: SelectorBox) -> Bool {
        guard let device = box.device else { return false }
        return device.box?.updateStartedAt != nil || BoxUpdate.updating(updates[device.deviceId])?.id == runtime.provider.rawValue
            || restarts[device.deviceId].map { !$0.timedOut } == true
    }

    /// Where a computer's header leads for its software: a Box's sheet, or a person's computer's
    /// one where it has Nuphos Desktop or CLIs to list. This iPhone's has neither.
    private func softwareChipState(_ box: SelectorBox) -> (open: () -> Void, updating: Bool, outdated: Bool)? {
        guard let device = box.device else { return nil }
        if let target = softwareTargets.first(where: { $0.deviceId == device.deviceId }) {
            let update = updates[target.deviceId]
            return ({ software = target }, device.box?.updateStartedAt != nil || BoxUpdate.updating(update) != nil, update.map(BoxUpdate.outdated) == true)
        }
        guard device.box == nil, box.id != thisIPhoneBox?.id, device.app != nil || !box.agents.isEmpty else { return nil }
        return ({ computer = .init(id: device.deviceId) }, restarts[device.deviceId].map { !$0.timedOut } == true, device.restartUpdate != nil)
    }

    /// A computer's software: Update while anything is outdated, Updating… while it runs, a chevron otherwise.
    @ViewBuilder private func softwareChip(_ box: SelectorBox) -> some View {
        if let chip = softwareChipState(box) {
            Button(action: chip.open) {
                if chip.updating {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.mini).tint(Theme.muted)
                        Text("Updating…")
                    }
                    .modifier(SoftwareChip(tint: Theme.muted))
                } else if chip.outdated {
                    HStack(spacing: 6) {
                        LucideIcon("rotate-cw").font(.system(size: 14))
                        Text("Update")
                    }
                    .modifier(SoftwareChip(tint: Theme.link))
                } else {
                    LucideIcon(systemName: "chevron.right").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.muted)
                        .frame(width: 32, height: 44).contentShape(.rect)
                }
            }
            .buttonStyle(.plain)
            // On the button: a label inside it does not name it, so the chevron would have none.
            .accessibilityLabel(chip.updating ? Text("Updating…") : chip.outdated ? Text("Update") : Text("Software"))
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
            let deletable = NewBox.deletable(isBox: device.box != nil, access: device.access)
            if desktopRuntimeId != nil || addsRuntime || deletable {
                Menu {
                    if let desktopRuntimeId, let team = store.selectedTeam {
                        Button {
                            desktop = .computer(teamId: team.id, runtimeId: desktopRuntimeId, token: store.token)
                        } label: { Label("Open computer desktop", image: "lucide-monitor") }
                        .accessibilityIdentifier("desktop-\(box.id)")
                    }
                    if addsRuntime {
                        Button { adding = .init(device: device, existing: box.agents) } label: {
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
                    LucideIcon("ellipsis").foregroundStyle(Theme.muted).frame(width: 44, height: 44).contentShape(.rect)
                }
                // Restarting Nuphos stops everything on the computer: nothing else starts meanwhile.
                .disabled(device.box?.updateStartedAt != nil)
                .accessibilityLabel("Computer actions")
                .accessibilityIdentifier("actions-\(box.id)")
            }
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

/// The header's Update chip: a small tinted capsule with a full-height target.
private struct SoftwareChip: ViewModifier {
    let tint: Color

    func body(content: Content) -> some View {
        content
            .font(.system(size: 15, weight: .medium)).foregroundStyle(tint).lineLimit(1)
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(Theme.sunken, in: Capsule())
            .frame(minHeight: 44).contentShape(.rect)
            .fixedSize()
    }
}
