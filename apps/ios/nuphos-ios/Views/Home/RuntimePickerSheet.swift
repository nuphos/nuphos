import SwiftUI

/// Browsing a Box never changes the selected agent. Only an agent row selects or moves.
///
/// The detents sit here, outside the view that reads the environment: on a
/// Mac, a sheet whose own body declares detents is first built with an empty
/// environment, and the missing `AgentStore` traps.
struct RuntimePickerSheet: View {
    var session: ChatSession?
    var onMove: (RuntimeInstance) -> Void = { _ in }
    @State private var detent = PresentationDetent.height(720)

    var body: some View {
        RuntimePicker(session: session, onMove: onMove, detent: $detent)
            .presentationDetents([.height(720), .large], selection: $detent)
    }
}

struct RuntimePicker: View {
    var session: ChatSession?
    var onMove: (RuntimeInstance) -> Void
    @Binding var detent: PresentationDetent
    /// A page of another sheet's stack, as Bot details push it, not a sheet of its own.
    var pushed = false
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var expanded: String?
    @State private var initialized = false
    @State private var managing = false
    @State private var signingIn: RuntimeInstance?
    @State private var pendingLocal: RuntimeInstance?

    private var selectedId: String? { session == nil ? store.selectedRuntimeId ?? store.newConversationRuntime?.id : session?.runtimeId ?? session?.runtime?.id }
    /// Whether a runtime can take a turn now: not an offline computer or one waiting for a sign-in.
    private func ready(_ runtime: RuntimeInstance) -> Bool {
        runtime.isSelectable && runtime.local?.online != false && store.quotas[runtime.id]?.needsSignIn != true
    }
    /// The selected runtime once it is signed out: its row signs it in again.
    private func needsSignIn(_ runtime: RuntimeInstance) -> Bool {
        runtime.id == selectedId && runtime.status == .active && runtime.local?.online != false
            && (runtime.local?.signedIn == false || store.quotas[runtime.id]?.needsSignIn == true)
    }
    /// The ready runtimes, the selected one signed out, and the user's own computers that are not: those stay
    /// listed, greyed with the reason, so a closed laptop does not look missing.
    private var choices: [RuntimeInstance] {
        let listed = store.runtimes.filter { ready($0) || needsSignIn($0) || $0.tier == .myComputers }
        // Only its owner moves a conversation.
        guard let session, !session.isOwner else { return listed }
        return []
    }
    private var boxes: [SelectorBox] { SelectorBox.picker(choices, devices: store.agentDevices, selectedId: selectedId) }
    private var browsing: Bool { !managing && signingIn == nil && scenePhase == .active }

    var body: some View {
            Group {
                if !store.runtimesLoaded, let error = store.runtimesError {
                    ContentUnavailableView {
                        Label("Couldn't load runtimes", image: "lucide-wifi-off")
                    } description: { Text(error) } actions: {
                        Button("Try again") { Task { await store.loadRuntimes() } }.buttonStyle(.bordered)
                    }
                } else if !store.runtimesLoaded {
                    ProgressView("Loading runtimes…").tint(Theme.muted)
                } else if boxes.isEmpty {
                    ContentUnavailableView("No runtimes", image: "lucide-cpu", description: Text("Open Nuphos on your computer to rent a computer from Nuphos or connect your own."))
                } else { boxList }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
            .navigationTitle("Choose runtime")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !pushed {
                    ToolbarItem(placement: .cancellationAction) {
                        DesignButton("Close", image: "lucide-x") { dismiss() }.labelStyle(.iconOnly).foregroundStyle(Theme.muted)
                    }
                }
            }
            .navigationDestination(isPresented: $managing) { RuntimesPage().navigationTitle("Runtimes") }
            .navigationDestination(item: $signingIn) { RuntimeDestination(runtime: $0) }
            .alert("Move to \(pendingLocal?.label ?? "")?", isPresented: Binding(get: { pendingLocal != nil }, set: { if !$0 { pendingLocal = nil } }), presenting: pendingLocal) { runtime in
                Button("Move") { onMove(runtime); dismiss() }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("This runtime runs on your computer. After the move, people in this task can reply only if they can use this computer; the others can still read it.")
            }
            .task(id: store.selectedTeam?.id) {
                initialized = false
                await store.loadRuntimes()
                openCurrentBox()
                await store.loadQuotas()
            }
            .task(id: "\(store.selectedTeam?.id ?? ""): \(browsing)") {
                guard browsing else { return }
                await store.pollAgentDevices()
            }
            .onChange(of: store.runtimes) { _, _ in openCurrentBox() }
            .inNavigationStack(!pushed)
        .tint(Theme.heading)
        .onChange(of: managing || signingIn != nil) { _, open in if open { detent = .large } }
    }

    private var boxList: some View {
        ScrollViewReader { proxy in
            List {
                ForEach(boxes) { box in
                    Section {
                        Button { withAnimation(.snappy(duration: 0.25)) { expanded = expanded == box.id ? nil : box.id } } label: {
                            SelectorBoxHeader(box: box, current: box.agents.contains { $0.id == selectedId }, expanded: expanded == box.id, metricsUnavailable: store.agentDevicesError, offline: box.offline)
                        }
                        .buttonStyle(.plain)
                        .disabled(box.offline)
                        .listRowInsets(EdgeInsets(top: 16, leading: 20, bottom: 16, trailing: 20))
                        .id(box.id)
                        .accessibilityIdentifier("box-\(box.id)")
                        .accessibilityValue(expanded == box.id ? "Expanded" : "Collapsed")
                        if expanded == box.id && !box.offline {
                            ForEach(box.agents) { runtime in
                                Button { if needsSignIn(runtime) { signingIn = runtime } else { select(runtime) } } label: {
                                    SelectorAgentRow(runtime: runtime, quota: store.quotas[runtime.id], selected: runtime.id == selectedId, signsIn: needsSignIn(runtime))
                                        .padding(.leading, 12)
                                }
                                .buttonStyle(RuntimeRowStyle())
                                .disabled(!ready(runtime) && !needsSignIn(runtime))
                                .accessibilityIdentifier("agent-\(runtime.id)")
                                .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20))
                            }
                        }
                    }.listRowBackground(Theme.surface)
                }
                Section {
                    Button { managing = true } label: {
                        Label("Manage computers and runtimes", image: "lucide-sliders-horizontal").font(.system(size: 14)).foregroundStyle(Theme.body)
                    }
                }.listRowBackground(Theme.surface)
            }
            .listSectionSpacing(20)
            .contentMargins(.top, 16, for: .scrollContent)
            .scrollContentBackground(.hidden)
            .onChange(of: expanded) { _, id in if let id { withAnimation(.snappy(duration: 0.25)) { proxy.scrollTo(id, anchor: .top) } } }
            .onAppear { if let expanded { proxy.scrollTo(expanded, anchor: .top) } }
            .refreshable {
                async let agents: Void = store.loadRuntimes()
                async let quotas: Void = store.loadQuotas()
                async let devices: Void = store.loadAgentDevices()
                _ = await (agents, quotas, devices)
            }
        }
    }

    private func openCurrentBox() {
        guard !initialized, !boxes.isEmpty else { return }
        expanded = boxes.first(where: { $0.agents.contains { $0.id == selectedId } })?.id ?? boxes.first?.id
        initialized = true
    }
    private func select(_ runtime: RuntimeInstance) {
        if let session {
            if runtime.id == selectedId { dismiss() }
            else if runtime.tier == .myComputers { pendingLocal = runtime }
            else { onMove(runtime); dismiss() }
        } else { store.selectRuntime(runtime); dismiss() }
    }
}

struct SelectorBoxHeader: View {
    let box: SelectorBox
    let current: Bool
    let expanded: Bool
    let metricsUnavailable: Bool
    var showsChevron = true
    /// Desktop's offline computer: one row that says so, with nothing to open.
    var offline = false
    /// Controls beside the name, such as the Runtimes page's Update chip and actions menu.
    var accessory: AnyView? = nil
    /// A lighter header for a computer whose runtimes sit indented beneath it.
    var compact = false
    /// With `compact`, a small control at the end of the status line, such as Update.
    var statusAccessory: AnyView? = nil
    private var metrics: AgentDevice.Metrics? { metricsUnavailable ? nil : box.device?.liveMetrics }
    var body: some View {
        if compact { compactBody } else { fullBody }
    }

    /// The name on a line of its own with the actions beside it, and one light
    /// status line below: usage in words, colored only when high.
    private var compactBody: some View {
        VStack(alignment: .leading, spacing: 2) {
            // The icon sits in the name's own row, centred on its line, in the same 28pt column
            // and 10pt gap a runtime row uses, so both names start at the same x.
            HStack(spacing: 10) {
                LucideIcon(systemName: box.isComputer ? "laptopcomputer" : "shippingbox")
                    .font(.system(size: 15, weight: .regular)).frame(width: 28).foregroundStyle(Theme.muted)
                Text(box.label).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.heading).lineLimit(2)
                Spacer(minLength: 4)
                if let accessory { accessory }
            }
            HStack(spacing: 8) {
                if offline { Text("Offline").font(.system(size: 12)).foregroundStyle(Theme.muted) }
                else if let metrics { SelectorMetricsLine(metrics: metrics) }
                Spacer(minLength: 4)
                if let statusAccessory { statusAccessory }
            }
            .padding(.leading, 38)
        }
        .frame(minHeight: 32).contentShape(Rectangle())
        .accessibilityElement(children: .contain)
        .accessibilityLabel(box.label)
    }

    private var fullBody: some View {
        HStack(alignment: .top, spacing: 12) {
            LucideIcon(systemName: box.isComputer ? "laptopcomputer" : "shippingbox")
                .font(.system(size: 20)).frame(width: 28).foregroundStyle(Theme.body)
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 4) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Text(box.label).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.heading).lineLimit(1)
                            if current { Text("Current").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.muted) }
                        }
                        Group {
                            if offline { Text("Offline · open Nuphos on that computer") }
                            else { Text("\(box.agents.count) \(box.agents.count == 1 ? "runtime" : "runtimes")") }
                        }
                        .font(.system(size: 12)).foregroundStyle(Theme.muted)
                    }
                    if let accessory {
                        Spacer(minLength: 4)
                        accessory
                    }
                }
                if let metrics {
                    SelectorMeters(metrics: metrics)
                    if expanded {
                        Text("Memory \(metrics.memory.formatted) · Disk \(metrics.disk.formatted)")
                            .font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted)
                    }
                }
            }
            Spacer(minLength: 6)
            if showsChevron && !offline {
                LucideIcon(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.muted).padding(.top, 4)
            }
        }
        .frame(minHeight: 48).contentShape(Rectangle())
        // Its controls stay their own elements.
        .accessibilityElement(children: accessory == nil ? .combine : .contain)
        .accessibilityLabel(box.label + (current ? ", current computer" : ""))
    }
}

/// "CPU 13% · MEM 76% · DISK 88%" on one line; a figure turns amber from 80% and red from 95%.
struct SelectorMetricsLine: View {
    let metrics: AgentDevice.Metrics
    private func part(_ title: String, _ value: Double) -> Text {
        let tint: Color = Theme.usageTint(value) ?? Theme.muted
        return Text(verbatim: "\(title) \(Int(value.rounded()))%").foregroundStyle(tint)
    }
    var body: some View {
        (part("CPU", metrics.cpuPercent) + Text(verbatim: "  ·  ").foregroundStyle(Theme.muted)
            + part("MEM", metrics.memory.percent) + Text(verbatim: "  ·  ").foregroundStyle(Theme.muted)
            + part("DISK", metrics.disk.percent))
            .font(.system(size: 12)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.85)
    }
}

/// A computer's CPU, memory and disk meters.
struct SelectorMeters: View {
    let metrics: AgentDevice.Metrics
    var body: some View {
        // A split view's sidebar, such as iPhone Duo's inner display,
        // is too narrow for three side by side: stack them instead.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { meters }
            VStack(spacing: 8) { meters }
        }
    }
    @ViewBuilder private var meters: some View {
        SelectorMeter(title: "CPU", value: metrics.cpuPercent)
        SelectorMeter(title: "MEM", value: metrics.memory.percent)
        SelectorMeter(title: "DISK", value: metrics.disk.percent)
    }
}

/// One resource: label, percent and a thin bar that turns amber at 80% and red at 95%.
private struct SelectorMeter: View {
    let title: String
    let value: Double
    private var tint: Color? { Theme.usageTint(value) }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 3) {
                Text(title).font(.system(size: 10, weight: .medium)).foregroundStyle(Theme.muted)
                Spacer(minLength: 1)
                Text("\(Int(value.rounded()))%").font(.system(size: 12, weight: .medium)).monospacedDigit()
                    .foregroundStyle(tint ?? Theme.body)
            }
            Capsule().fill(Theme.hairline).frame(height: 3).overlay(alignment: .leading) {
                GeometryReader { proxy in Capsule().fill(tint ?? Theme.link).frame(width: proxy.size.width * value / 100) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(title) usage")
        .accessibilityValue("\(Int(value.rounded())) percent used")
    }
}

/// `.plain` fades a disabled row as a whole, the reason it can't be picked too.
private struct RuntimeRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.5 : 1)
    }
}

struct SelectorAgentRow: View {
    let runtime: RuntimeInstance
    let quota: RuntimeQuota?
    let selected: Bool
    /// Choosing it signs it in again, so the row says so.
    var signsIn = false
    /// Its CLI, or Nuphos on its Box, is restarting for an update: it is back soon, not offline.
    var updating = false
    /// One line: the name, and its status or quota in small type at the end.
    var compact = false
    @Environment(\.isEnabled) private var isEnabled
    /// Stands in for the runtime's own name, as a computer's name does when it has only this runtime.
    private var name: String { SelectorBox.agentName(runtime) }
    @ScaledMetric(relativeTo: .subheadline) private var titleSize = 16.0
    @ScaledMetric(relativeTo: .footnote) private var detailSize = 13.0
    var body: some View {
        if compact { compactBody } else { fullBody }
    }

    private var compactBody: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                BrandLogo(name: RuntimeInstance.Provider.logo(runtime.provider.rawValue), size: 16).frame(width: 28).foregroundStyle(Theme.heading)
                Text(name).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                Spacer(minLength: 6)
                compactTrailing
            }
            if !updating, runtime.status == .active, let reason = runtime.local?.unavailableReason {
                Text(reason).font(.system(size: 12)).foregroundStyle(Theme.muted).padding(.leading, 38)
            }
        }
        .frame(minHeight: 32).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var compactTrailing: some View {
        if updating {
            Text("Updating…").font(.system(size: 12)).foregroundStyle(Theme.muted)
        } else if runtime.status != .active {
            Text("Disabled").font(.system(size: 12)).foregroundStyle(Theme.muted)
        } else if runtime.local?.unavailableReason != nil {
            Text("Unavailable").font(.system(size: 12)).foregroundStyle(Theme.muted)
        } else if runtime.local?.online == false {
            Text("Offline").font(.system(size: 12)).foregroundStyle(Theme.muted)
        } else if quota?.needsSignIn == true {
            Text("Signed out").font(.system(size: 12)).foregroundStyle(Theme.muted)
        } else if let quota = quota?.withMostLeft, let window = quota.tightest {
            HStack(spacing: 6) {
                QuotaGauge(window: window).frame(width: 28)
                QuotaText(family: quota.tightestFamily, window: window, left: window.isExhausted ? String(localized: "Limit reached") : "\(window.leftPercent)%", resets: RuntimeQuota.resetsDuration(window.resetsAt))
            }
        }
    }

    private var fullBody: some View {
        HStack(spacing: 12) {
            BrandLogo(name: RuntimeInstance.Provider.logo(runtime.provider.rawValue), size: 20).frame(width: 28).foregroundStyle(Theme.heading)
                .opacity(isEnabled ? 1 : 0.45)
            VStack(alignment: .leading, spacing: 5) {
                // A row that can't be picked dims its name, not the reason under it.
                Text(name).font(.system(size: titleSize, weight: .medium)).foregroundStyle(Theme.heading).fixedSize(horizontal: false, vertical: true)
                    .opacity(isEnabled ? 1 : 0.45)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { details }
                    VStack(alignment: .leading, spacing: 2) { details }
                }
            }
            Spacer(minLength: 4)
            if signsIn { Text("Sign in").font(.system(size: detailSize, weight: .medium)).foregroundStyle(Theme.link) }
            if selected { LucideIcon("check").font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.heading) }
        }.frame(minHeight: 48).contentShape(Rectangle())
            .accessibilityElement(children: .combine)
    }
    @ViewBuilder private var details: some View {
        if name != runtime.providerName { Text(runtime.providerName).font(.system(size: detailSize)).foregroundStyle(Theme.muted) }
        if updating {
            Text("Updating…").font(.system(size: detailSize)).foregroundStyle(Theme.muted)
        } else if runtime.status != .active {
            Text("Disabled").font(.system(size: detailSize)).foregroundStyle(Theme.muted)
        } else if let reason = runtime.local?.unavailableReason {
            Text(verbatim: "\(String(localized: "Unavailable")) · \(reason)").font(.system(size: detailSize)).foregroundStyle(Theme.muted)
        } else if runtime.local?.online == false {
            Text("Offline · open Nuphos on that computer").font(.system(size: detailSize)).foregroundStyle(Theme.muted)
        } else if runtime.local?.signedIn == false || quota?.needsSignIn == true {
            Text("Signed out").font(.system(size: detailSize)).foregroundStyle(Theme.muted)
        }
        if let quota { QuotaLine(quota: quota.withMostLeft) }
    }
}

/// Model, effort and fast-mode controls for one conversation.
struct ModelSettingsSheet: View {
    var session: ChatSession?
    /// A page of another sheet's stack, as Bot details push it, not a sheet of its own.
    var pushed = false
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    private var config: SessionConfigState? { if let session { session.sessionConfig } else { store.newModelConfig } }
    private var error: String? { if let session { session.sessionConfigError } else { store.newModelError } }
    private var saving: Bool { session?.sessionConfigSaving ?? store.newModelSaving }

    private func refresh() async {
        if let session { await session.refreshSessionConfig() }
        else { await store.loadNewModelConfig() }
    }

    private func select(_ id: String, _ value: String) async {
        if let session { await session.setSessionConfig(configId: id, value: value) }
        else { await store.setNewModelConfig(configId: id, value: value) }
    }

    var body: some View {
            Group {
                if let config, !config.options.isEmpty {
                    List {
                        if session?.loaded == true, session?.ownsChat == false {
                            Text("Only the owner can change model settings.").font(.system(size: 13)).foregroundStyle(Theme.muted).listRowBackground(Color.clear)
                        }
                        if let hint = session?.pendingModelSettings.isEmpty == false ? String(localized: "Changes apply after this reply.") : config.hint {
                            Text(hint).font(.system(size: 13)).foregroundStyle(Theme.muted).listRowBackground(Color.clear)
                        }
                        if let error {
                            Text(error).font(.system(size: 13)).foregroundStyle(Theme.danger).listRowBackground(Color.clear)
                            Button("Try again") { Task { await refresh() } }.disabled(saving)
                        }
                        ForEach(config.options) { option in
                            Section(option.name) {
                                ForEach(option.choices) { choice in
                                    Button {
                                        Task { await select(option.id, choice.value) }
                                    } label: {
                                        HStack {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(choice.name).font(.system(size: 15)).foregroundStyle(Theme.heading)
                                                if let d = choice.description, !d.isEmpty {
                                                    Text(d).font(.system(size: 12)).foregroundStyle(Theme.muted)
                                                }
                                            }
                                            Spacer()
                                            if choice.value == (session?.pendingModelSettings[option.id] ?? option.currentValue) {
                                                LucideIcon("check").font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.heading)
                                            }
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(!config.isEditable || saving || (session != nil && (session?.ownsChat != true || error != nil)))
                                }
                            }
                            .listRowBackground(Theme.surface)
                        }
                    }
                    .scrollContentBackground(.hidden)
                } else if let error {
                    ContentUnavailableView {
                        Label("Couldn't load model settings", image: "lucide-wifi-off")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("Try again") { Task { await refresh() } }.buttonStyle(.bordered)
                    }
                } else if let config {
                    ContentUnavailableView(config.modelTitle, image: "lucide-sliders-horizontal", description: Text(config.hint ?? ""))
                } else {
                    ProgressView("Getting model settings…").tint(Theme.muted)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
            .navigationTitle("Model")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                if !pushed { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            }
            .task { await refresh() }
            .refreshable { await refresh() }
            .inNavigationStack(!pushed)
        .tint(Theme.heading)
    }
}

/// "62% left · resets in 2h 10m" for the quota's tightest window, after the model
/// family it covers on Antigravity, or the reason there's nothing to show.
struct QuotaLine: View {
    let quota: RuntimeQuota

    var body: some View {
        if let window = quota.tightest {
            HStack(spacing: 6) {
                QuotaGauge(window: window).frame(width: 44)
                QuotaText(family: quota.tightestFamily, window: window, left: window.isExhausted ? String(localized: "Limit reached") : String(localized: "\(window.leftPercent)% left"), resets: RuntimeQuota.resetsIn(window.resetsAt))
            }
            .accessibilityElement(children: .combine)
        } else if quota.needsSignIn {
            Text("\(Image("lucide-circle-alert")) Sign in required")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.attention)
        }
    }
}

/// The words beside a usage bar. With a model family in front they can need a second line,
/// which never starts inside the time.
private struct QuotaText: View {
    let family: String?
    let window: RuntimeQuota.Window
    let left: String
    let resets: String?

    var body: some View {
        let shown = family == nil ? resets : resets.map(RuntimeQuota.keepingTimeWhole)
        Text(line(shown))
            .font(.system(size: 12))
            .monospacedDigit()
            .foregroundStyle(window.labelTint ?? Theme.muted)
            .accessibilityLabel(line(resets))
    }

    private func line(_ resets: String?) -> String {
        [family, left, resets].compactMap(\.self).joined(separator: " · ")
    }
}

/// A usage bar that starts full and drains like a battery.
struct QuotaGauge: View {
    let window: RuntimeQuota.Window

    var body: some View {
        Gauge(value: Double(window.leftPercent), in: 0...100) { EmptyView() }
            .gaugeStyle(.accessoryLinearCapacity)
            .tint(window.labelTint ?? Theme.link)
            .scaleEffect(y: 0.8)
    }
}

extension Theme {
    /// Amber from 80% used and red from 95%, as on Desktop and Android, for quotas and a
    /// computer's meters alike; nil below that.
    static func usageTint(_ usedPercent: Double) -> Color? {
        usedPercent >= 95 ? danger : usedPercent >= 80 ? warning : nil
    }
}

extension RuntimeQuota.Window {
    /// The label carries it too, since an empty bar has no fill left to colour.
    var labelTint: Color? { Theme.usageTint(usedPercent) }
}

extension View {
    /// Its own navigation stack as a sheet; none when pushed onto another's.
    @ViewBuilder func inNavigationStack(_ own: Bool) -> some View {
        if own { NavigationStack { self } } else { self }
    }
}
