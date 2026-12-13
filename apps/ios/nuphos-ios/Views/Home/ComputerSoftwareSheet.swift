import SwiftUI

/// A person's computer's software, from its header on the Runtimes page (#6798): its Nuphos
/// Desktop, which its owner restarts into the update it downloaded, as Desktop's ⋯ menu does,
/// and its CLIs, which are updated on that computer and only listed here.
struct ComputerSoftwareSheet: View {
    @Environment(AgentStore.self) private var store
    let team: Team
    let deviceId: String
    /// Shared with the page, which notices the computer coming back and the restart timing out.
    @Binding var restart: BoxUpdate.Restart?
    /// Each CLI's version by provider, once read.
    @State private var versions: [String: String]?
    @State private var confirming = false
    @State private var requesting = false
    @State private var failure: String?
    @State private var height: CGFloat = 320
    @State private var inset: CGFloat = 0

    private var device: AgentDevice? { store.agentDevices.first { $0.deviceId == deviceId } }
    private var label: String { device?.label ?? "" }
    private var app: AgentDevice.App? { device?.app }
    private var restarting: Bool { requesting || (restart != nil && restart?.timedOut != true) }
    /// Only the owner's own computers report their Nuphos Desktop.
    private var owner: Bool { device?.access == "owner" }

    /// One runtime for each CLI on the computer; Grok updates itself, so it has no row.
    private var clis: [RuntimeInstance] {
        var seen = Set<String>()
        return store.runtimes.filter { $0.local?.deviceId == deviceId && $0.provider.rawValue != "grok" && seen.insert($0.provider.rawValue).inserted }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(label).font(.title2.weight(.semibold)).foregroundStyle(Theme.heading)
                    Text("Software on this computer").font(.subheadline).foregroundStyle(Theme.muted)
                }
                .padding(.horizontal, 4)
                VStack(spacing: 0) {
                    if versions == nil {
                        ProgressView().tint(Theme.muted).frame(maxWidth: .infinity, minHeight: 64)
                    } else {
                        if app != nil || !owner {
                            row(id: "desktop", icon: AnyView(LucideIcon("box").font(.system(size: 18))), name: "Nuphos Desktop") {
                                desktopCaption
                            } trailing: { desktopTrailing }
                            if !clis.isEmpty { Divider().padding(.leading, 56) }
                        }
                        ForEach(clis) { runtime in
                            let provider = runtime.provider.rawValue
                            row(id: provider, icon: AnyView(BrandLogo(name: RuntimeInstance.Provider.logo(provider), size: 20)), name: RuntimeInstance.Provider.name(provider)) {
                                Text(verbatim: versions?[provider] ?? "—").foregroundStyle(Theme.muted)
                            } trailing: { EmptyView() }
                            if runtime.id != clis.last?.id { Divider().padding(.leading, 56) }
                        }
                    }
                }
                .background(Theme.surface, in: .rect(cornerRadius: 16))
                if let state {
                    state.padding(.horizontal, 4)
                } else if let update = device?.restartUpdate {
                    Text("Restart installs Nuphos Desktop \(update) on \(label). It does not change the CLIs: update those on that computer.")
                        .font(.subheadline).foregroundStyle(Theme.muted).padding(.horizontal, 4)
                }
            }
            .padding(.horizontal, 20).padding(.top, 28).padding(.bottom, 12)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Theme.canvas)
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { inset = $0 }
        .presentationDetents([.height(height + inset), .large])
        .task { await load() }
        .alert("Restart Nuphos on \(label)?", isPresented: $confirming) {
            Button("Cancel", role: .cancel) {}
            Button("Restart to update") { Task { await start() } }
        } message: {
            Text("Restarts Nuphos Desktop on \(label) now to install \(device?.restartUpdate ?? ""). CLIs are not changed. Every Task running on it stops where it is, and its other Tasks wait until it reconnects.")
        }
        .alert("Couldn't restart", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }), presenting: failure) { _ in
            Button("OK", role: .cancel) {}
        } message: { Text($0) }
    }

    private func row(id: String, icon: AnyView, name: String, @ViewBuilder caption: () -> some View, @ViewBuilder trailing: () -> some View) -> some View {
        let label = VStack(alignment: .leading, spacing: 3) {
            Text(name).font(.body).foregroundStyle(Theme.heading)
            caption().font(.subheadline).monospacedDigit()
        }
        let trailing = trailing()
        return HStack(spacing: 12) {
            icon.foregroundStyle(Theme.heading).frame(width: 28)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { label.frame(maxWidth: .infinity, alignment: .leading); trailing }
                VStack(alignment: .leading, spacing: 8) { label; trailing }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(minHeight: 44)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("software-\(id)")
    }

    @ViewBuilder private var desktopCaption: some View {
        if restarting {
            Text("Restarting…").foregroundStyle(Theme.link)
        } else if let app, let update = app.update {
            HStack(spacing: 6) {
                Text(verbatim: app.version).foregroundStyle(Theme.muted)
                Text(verbatim: "→").foregroundStyle(Theme.muted)
                Text(verbatim: update.version).fontWeight(.semibold).foregroundStyle(Theme.heading)
            }
        } else {
            Text(verbatim: app?.version ?? "—").foregroundStyle(Theme.muted)
        }
    }

    @ViewBuilder private var desktopTrailing: some View {
        if restarting {
            ProgressView().controlSize(.small).tint(Theme.muted)
        } else if device?.restartUpdate != nil {
            // After a restart that did not come back there is nothing to restart into until it is open again.
            Button("Restart") { confirming = true }
                .buttonStyle(CapsuleButtonStyle()).disabled(restart != nil || device?.running != true)
                .accessibilityIdentifier("restart-desktop")
        } else if let app, app.update == nil {
            LucideIcon("circle-check").font(.system(size: 18)).foregroundStyle(Theme.success).accessibilityLabel("Up to date")
        }
    }

    /// Under the rows: what is happening, how it ended, or why there is nothing to restart.
    private var state: AnyView? {
        if restarting {
            return AnyView(StateLine(icon: .spinner, title: String(localized: "Restarting Nuphos…"), text: String(localized: "Tasks on \(label) wait until it reconnects.")))
        }
        if restart != nil {
            return AnyView(StateLine(icon: .image("lucide-triangle-alert", Theme.attention), title: String(localized: "\(label) didn't come back"),
                                     text: String(localized: "Nuphos on it has not reconnected 5 minutes after the update started. Open Nuphos on that computer.")))
        }
        guard let app else {
            return owner ? nil : AnyView(StateLine(icon: .image("lucide-rotate-cw", Theme.link), title: String(localized: "Version not shown"),
                                                   text: String(localized: "Only the owner of \(label) can update Nuphos on it.")))
        }
        guard let update = app.update else {
            return AnyView(StateLine(icon: .image("lucide-circle-check", Theme.success), title: String(localized: "Up to date"),
                                     text: String(localized: "Nuphos Desktop is on the latest version.")))
        }
        if !update.ready {
            return AnyView(StateLine(icon: .spinner, title: String(localized: "Downloading Nuphos Desktop \(update.version)"),
                                     text: String(localized: "Restart is offered once it is downloaded.")))
        }
        if !BoxUpdate.restartsIntoUpdate(app.version) {
            return AnyView(StateLine(icon: .image("lucide-rotate-cw", Theme.link), title: String(localized: "Nuphos Desktop \(update.version) is ready"),
                                     text: String(localized: "Quit Nuphos fully on it (⌘Q on a Mac) and reopen it.")))
        }
        return nil
    }

    private func load() async {
        let token = store.token
        let teamId = team.id
        let clis = clis
        versions = await withTaskGroup(of: (String, String?).self) { group in
            for runtime in clis {
                group.addTask {
                    let status: BoxUpdate.LocalStatus? = try? await WorkspaceAPI.request(
                        BoxUpdate.path(teamId: teamId, runtimeId: runtime.id) + "/status", token: token)
                    return (runtime.provider.rawValue, BoxUpdate.cliVersion(status))
                }
            }
            return await group.reduce(into: [:]) { versions, read in versions[read.0] = read.1 }
        }
    }

    private func start() async {
        requesting = true
        defer { requesting = false }
        // Read before asking: its next connection is what tells it is back.
        let seen = device?.lastSeenAt
        do {
            try await AgentChatAPI.send("POST", "teams/\(team.id)/computers/\(deviceId)/app-update", token: store.token, body: JSONValue?.none, timeout: 60)
            restart = .init(startedAt: .now, lastSeenAt: seen)
        } catch {
            failure = error.localizedDescription
        }
    }
}

extension AgentDevice {
    /// The downloaded Nuphos Desktop update its Restart installs; none on a Desktop too old to restart into it.
    var restartUpdate: String? {
        guard let app, let update = app.update, update.ready, BoxUpdate.restartsIntoUpdate(app.version) else { return nil }
        return update.version
    }
}
