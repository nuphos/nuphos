import SwiftUI

/// A computer's software, from its header on the Runtimes page (#6794): the Nuphos runtime and
/// each CLI with its own Update. A CLI's Update restarts only that CLI; the runtime's restarts
/// Nuphos on the computer. Update is for whoever manages the computer, as on Desktop; the backend
/// checks it.
struct ComputerSoftwareSheet: View {
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let team: Team
    let deviceId: String
    /// Any runtime on the computer: each reports, and updates, the same host.
    let runtimeId: String
    /// Shared with the page, whose header shows the same chip.
    @Binding var update: ComputerUpdate.Status.Update?
    /// Shared with the page, which reads the computer until Nuphos is back on its new version.
    @Binding var restart: ComputerUpdate.Restart?
    /// The Update being sent.
    @State private var requesting: String?
    @State private var confirming: String?
    @State private var failure: String?
    /// The CLI updated on its own here, once it is back.
    @State private var updated: String?
    @State private var height: CGFloat = 320
    @State private var inset: CGFloat = 0

    private var device: AgentDevice? { store.agentDevices.first { $0.deviceId == deviceId } }
    private var label: String { device?.label ?? "" }
    /// A computer away reports nothing: an update last read as underway may not be.
    private var online: Bool { device?.running == true }
    /// Nuphos on the computer restarts for the runtime's Update.
    private var restarting: Bool { restart != nil || requesting == ComputerUpdate.runtime }
    private var rows: [ComputerUpdate.Row] {
        (update.map { ComputerUpdate.rows($0) } ?? []).map { row in
            var row = row
            // A CLI's Update sent and not answered yet shows as underway.
            if row.id == requesting, row.id != ComputerUpdate.runtime { row.updating = true }
            return row
        }
    }
    private var running: ComputerUpdate.Row? { ComputerUpdate.updating(update) }
    private var busy: Bool { requesting != nil || restarting || running != nil }
    private var mayUpdate: Bool { device != nil }
    private var outdated: [ComputerUpdate.Row] { rows.filter(\.newer) }
    private var path: String { ComputerUpdate.path(teamId: team.id, runtimeId: runtimeId) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(label).font(.title2.weight(.semibold)).foregroundStyle(Theme.heading)
                    Text("Software on this computer").font(.subheadline).foregroundStyle(Theme.muted)
                    if let metrics = device?.liveMetrics {
                        Text("Memory \(metrics.memory.formatted) · Disk \(metrics.disk.formatted)")
                            .font(.footnote.monospacedDigit()).foregroundStyle(Theme.muted)
                    }
                }
                .padding(.horizontal, 4)
                VStack(spacing: 0) {
                    ForEach(rows) { item in
                        row(item)
                        if item.id != rows.last?.id { Divider().padding(.leading, 56) }
                    }
                }
                .background(Theme.surface, in: .rect(cornerRadius: 16))
                if let state {
                    state.padding(.horizontal, 4)
                } else if let footnote {
                    Text(footnote).font(.subheadline).foregroundStyle(Theme.muted).padding(.horizontal, 4)
                }
            }
            .padding(.horizontal, 20).padding(.top, 28).padding(.bottom, 12)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Theme.canvas)
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { inset = $0 }
        // As tall as what it shows, as drawn; more than fits scrolls.
        .presentationDetents([.height(height + inset), .large])
        .task { await load() }
        .onChange(of: running?.id) { before, now in
            if let before, now == nil, rows.first(where: { $0.id == before })?.error == nil { updated = before }
        }
        .alert(confirmTitle, isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }), presenting: confirming) { target in
            Button("Cancel", role: .cancel) {}
            Button("Update and restart") { Task { await start(target) } }
        } message: { Text(confirmMessage($0)) }
        .alert("Couldn't update", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }), presenting: failure) { _ in
            Button("OK", role: .cancel) {}
        } message: { Text($0) }
    }

    // MARK: Rows

    private func name(_ id: String) -> String {
        id == ComputerUpdate.runtime ? String(localized: "Nuphos runtime") : RuntimeInstance.Provider.name(id)
    }

    @ViewBuilder private func icon(_ id: String) -> some View {
        if id == ComputerUpdate.runtime {
            LucideIcon("package").font(.system(size: 18)).foregroundStyle(Theme.heading)
        } else {
            BrandLogo(name: RuntimeInstance.Provider.logo(id), size: 20).foregroundStyle(Theme.heading)
        }
    }

    private func row(_ row: ComputerUpdate.Row) -> some View {
        let label = VStack(alignment: .leading, spacing: 3) {
            Text(name(row.id)).font(.body).foregroundStyle(Theme.heading)
            caption(row).font(.subheadline).monospacedDigit()
        }
        return HStack(spacing: 12) {
            icon(row.id).frame(width: 28)
            // When the name and versions don't fit beside the button, the button goes under them,
            // so a version is never broken in two.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { label.frame(maxWidth: .infinity, alignment: .leading); trailing(row) }
                VStack(alignment: .leading, spacing: 8) { label; trailing(row) }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(minHeight: 44)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("software-\(row.id)")
    }

    @ViewBuilder private func caption(_ row: ComputerUpdate.Row) -> some View {
        if row.updating, online, let latest = row.latest {
            Text("Installing \(latest)…").foregroundStyle(Theme.link)
        } else if online, let current = row.unnamed {
            Text(verbatim: "\(current) · \(String(localized: "Couldn't update"))").foregroundStyle(Theme.attention)
        } else if row.error != nil {
            Text("Couldn't update").foregroundStyle(Theme.attention)
        } else if row.newer, let current = row.current, let latest = row.latest {
            HStack(spacing: 6) {
                Text(verbatim: current).foregroundStyle(Theme.muted)
                Text(verbatim: "→").foregroundStyle(Theme.muted)
                Text(verbatim: latest).fontWeight(.semibold).foregroundStyle(Theme.heading)
            }
        } else if updated == row.id, let current = row.current {
            Text("\(current) · Updated").foregroundStyle(Theme.success)
        } else {
            Text(verbatim: row.current ?? "—").foregroundStyle(Theme.muted)
        }
    }

    @ViewBuilder private func trailing(_ row: ComputerUpdate.Row) -> some View {
        if row.updating, online {
            ProgressView().controlSize(.small).tint(Theme.muted)
        } else if restarting, row.id == ComputerUpdate.runtime {
            capsule("Updating…", target: row.id)
        } else if mayUpdate, individually(row.id), row.error != nil {
            capsule("Retry", target: row.id)
        } else if mayUpdate, individually(row.id), row.newer {
            capsule("Update", target: row.id)
        } else if !row.newer, row.current != nil {
            LucideIcon("circle-check").font(.system(size: 18)).foregroundStyle(Theme.success).accessibilityLabel("Up to date")
        }
    }

    private func individually(_ target: String) -> Bool { update?.targets?.contains(target) == true }

    private func capsule(_ title: LocalizedStringKey, target: String) -> some View {
        Button(title) { confirming = target }
            .buttonStyle(CapsuleButtonStyle()).disabled(busy || !online)
            .accessibilityIdentifier("update-\(target)")
    }

    // MARK: State and footnote

    /// Under the rows: what is happening, how it ended, or why nothing can be done.
    private var state: AnyView? {
        if restarting {
            return AnyView(StateLine(icon: .spinner, title: String(localized: "Updating, restarting…"), text: String(localized: "Tasks on \(label) wait until it reconnects.")))
        }
        if !online {
            return AnyView(StateLine(icon: .image("lucide-triangle-alert", Theme.attention), title: String(localized: "\(label) is offline"),
                                     text: String(localized: "This computer isn't responding. It may be offline. Turn it on or reconnect it, then try again.")))
        }
        if let sent = rows.first(where: \.updating) {
            let cli = name(sent.id)
            return AnyView(StateLine(icon: .spinner, title: String(localized: "Restarting \(cli)…"),
                                     text: String(localized: "\(cli) Tasks on \(label) wait until it is back. Other Tasks are not interrupted.")))
        }
        if let failed = rows.first(where: { $0.error != nil }) {
            let cli = name(failed.id), current = failed.current ?? "—"
            // The computer's own words come first, as it sent them; trying again may not be what fixes it (#8193).
            // They can already say which version it is still on, so the line after them does not; when they don't, its row does.
            let text = if let reason = failed.error, !reason.isEmpty {
                reason + "\n" + String(localized: "Other CLIs, Nuphos and Tasks on other CLIs were not affected.")
            } else {
                String(localized: "\(cli) is still \(current). Other CLIs, Nuphos and Tasks on other CLIs were not affected. Try again.")
            }
            return AnyView(StateLine(icon: .image("lucide-triangle-alert", Theme.attention), title: String(localized: "Couldn't update \(cli)"), text: text))
        }
        if let updated, let row = rows.first(where: { $0.id == updated }) {
            let cli = name(updated)
            return AnyView(StateLine(icon: .image("lucide-circle-check", Theme.success), title: String(localized: "\(cli) updated"),
                                     text: String(localized: "Send a message to continue a \(cli) Task that stopped. New Tasks use \(row.current ?? "—").")))
        }
        if update != nil && outdated.isEmpty {
            return AnyView(StateLine(icon: .image("lucide-circle-check", Theme.success), title: String(localized: "Up to date"),
                                     text: String(localized: "Nuphos and its CLIs are on the latest version.")))
        }
        return nil
    }

    /// Which Tasks an Update stops, while there is one to choose.
    private var footnote: String? {
        guard mayUpdate, !busy, !outdated.isEmpty, update?.targets != nil else { return nil }
        if outdated.count == 1, let only = outdated.first, only.id != ComputerUpdate.runtime {
            let others = rows.filter { $0.id != only.id && $0.id != ComputerUpdate.runtime }.map { name($0.id) }
            return others.isEmpty
                ? String(localized: "Restarts only \(name(only.id)).")
                : String(localized: "Restarts only \(name(only.id)). \(others.formatted(.list(type: .and))) and their Tasks keep running.")
        }
        return String(localized: "Updating one CLI restarts only that CLI: only its running Tasks stop. Nuphos runtime restarts Nuphos and stops every running Task on \(label).")
    }

    // MARK: Confirmation

    private var confirmTitle: String {
        switch confirming {
        case ComputerUpdate.runtime: String(localized: "Update Nuphos runtime?")
        case let target?: String(localized: "Update \(name(target))?")
        case nil: ""
        }
    }

    private func confirmMessage(_ target: String) -> String {
        let latest = rows.first { $0.id == target }?.latest ?? ""
        switch target {
        case ComputerUpdate.runtime:
            return String(localized: "Restarts Nuphos on \(label) now to install \(latest). Every Task running on it stops where it is. Send a message to continue a stopped Task. CLIs are not changed.")
        default:
            let cli = name(target)
            return String(localized: "Restarts \(cli) on \(label) now to install \(latest). A \(cli) Task running now stops where it is; other Tasks keep running. Send a message to continue a stopped Task.")
        }
    }

    // MARK: Requests

    private func load() async {
        do {
            let status: ComputerUpdate.Status = try await WorkspaceAPI.request(path + "/status", token: store.token)
            // While the computer is away it reports nothing: what was last read stays.
            if let read = status.runtimeUpdate { update = read }
        } catch {}
    }

    private func start(_ target: String) async {
        requesting = target
        updated = nil
        defer { requesting = nil }
        do {
            try await AgentChatAPI.send("POST", path + "/update", token: store.token, body: JSONValue.object(["target": .string(target)]), timeout: 60)
            if target == ComputerUpdate.runtime, let latest = rows.first(where: { $0.id == target })?.latest {
                restart = .init(version: latest, since: .now)
            }
            // The host notes a CLI's update before the backend answers.
            await load()
        } catch AgentChatAPI.Conflict.other(_, let message, _) {
            failure = message
        } catch {
            failure = error.localizedDescription
        }
    }
}

/// One line under the rows: an icon or spinner, a title and what it means.
private struct StateLine: View {
    enum Icon { case spinner, image(String, Color) }
    let icon: Icon?
    let title: String?
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            switch icon {
            case .spinner: ProgressView().controlSize(.small).tint(Theme.muted)
            case let .image(name, tint): Image(name).renderingMode(.template).resizable().scaledToFit().frame(width: 18, height: 18).foregroundStyle(tint)
            case nil: EmptyView()
            }
            VStack(alignment: .leading, spacing: 2) {
                if let title { Text(title).font(.body.weight(.medium)).foregroundStyle(Theme.heading) }
                Text(text).font(.subheadline).foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("software-state")
    }
}

/// A row's Update: drawn here rather than `.bordered`, whose disabled capsule all but disappears.
private struct CapsuleButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.medium))
            .foregroundStyle(enabled ? Theme.link : Theme.muted)
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(enabled ? Theme.link.opacity(0.12) : Theme.sunken, in: Capsule())
            .frame(minHeight: 44).contentShape(.rect)
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}
