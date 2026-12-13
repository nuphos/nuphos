import SwiftUI

/// A Box's software, from its header on the Runtimes page (#6794): the Nuphos runtime and each
/// CLI with its own Update, and Update all. A CLI's Update restarts only that CLI; the runtime's
/// and Update all restart Nuphos on the Box. Update is for a team administrator who manages the
/// Box, as on Desktop; the backend checks both.
struct BoxSoftwareSheet: View {
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let team: Team
    let deviceId: String
    /// Any runtime on the Box: each reports, and updates, the same host.
    let runtimeId: String
    /// Shared with the page, whose header shows the same chip.
    @Binding var update: BoxUpdate.Status.Update?
    @State private var loadFailed = false
    /// The Update being sent.
    @State private var requesting: String?
    @State private var confirming: String?
    @State private var failure: String?
    @State private var resuming = false
    /// How the last restart of Nuphos ended, once its host is back or the backend gave up on it.
    @State private var ended: Bool?
    /// The CLI updated on its own here, once it is back.
    @State private var updated: String?
    @State private var height: CGFloat = 320
    @State private var inset: CGFloat = 0

    private var device: AgentDevice? { store.agentDevices.first { $0.deviceId == deviceId } }
    private var label: String { device?.label ?? "" }
    /// Nuphos on the Box restarts: the runtime's Update or Update all.
    private var restarting: Bool {
        device?.box?.updateStartedAt != nil || requesting == BoxUpdate.runtime || requesting == BoxUpdate.all
    }
    private var rows: [BoxUpdate.Row] { update.map { BoxUpdate.rows($0) } ?? [] }
    private var running: BoxUpdate.Row? { BoxUpdate.updating(update) }
    private var busy: Bool { requesting != nil || restarting || running != nil }
    private var mayUpdate: Bool { team.isAdministrator && device?.canManage == true }
    private var outdated: [BoxUpdate.Row] { rows.filter(\.newer) }
    private var path: String { BoxUpdate.path(teamId: team.id, runtimeId: runtimeId) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(label).font(.title2.weight(.semibold)).foregroundStyle(Theme.heading)
                    Text("Software on this computer").font(.subheadline).foregroundStyle(Theme.muted)
                }
                .padding(.horizontal, 4)
                VStack(spacing: 0) {
                    if update == nil && !loadFailed {
                        ProgressView().tint(Theme.muted).frame(maxWidth: .infinity, minHeight: 64)
                    } else {
                        let shown = loadFailed ? unavailableRows : rows
                        ForEach(shown) { item in
                            row(item)
                            if item.id != shown.last?.id { Divider().padding(.leading, 56) }
                        }
                    }
                }
                .background(Theme.surface, in: .rect(cornerRadius: 16))
                if let state {
                    state.padding(.horizontal, 4)
                } else if let footnote {
                    Text(footnote).font(.subheadline).foregroundStyle(Theme.muted).padding(.horizontal, 4)
                }
                action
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
        .onChange(of: device?.box?.updateStartedAt) { before, now in
            if before != nil, now == nil { Task { await finish() } }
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
        id == BoxUpdate.runtime ? String(localized: "Nuphos runtime") : RuntimeInstance.Provider.name(id)
    }

    @ViewBuilder private func icon(_ id: String) -> some View {
        if id == BoxUpdate.runtime {
            LucideIcon("box").font(.system(size: 18)).foregroundStyle(Theme.heading)
        } else {
            BrandLogo(name: RuntimeInstance.Provider.logo(id), size: 20).foregroundStyle(Theme.heading)
        }
    }

    /// Without versions, the rows the Box is known to have, with nothing to update.
    private var unavailableRows: [BoxUpdate.Row] {
        let providers = store.runtimes.filter { $0.local?.deviceId == deviceId }.map(\.provider.rawValue).filter { $0 != "grok" }
        return ([BoxUpdate.runtime] + NSOrderedSet(array: providers).compactMap { $0 as? String }).map { BoxUpdate.Row(id: $0, current: nil, latest: nil) }
    }

    private func row(_ row: BoxUpdate.Row) -> some View {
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

    @ViewBuilder private func caption(_ row: BoxUpdate.Row) -> some View {
        if row.updating, let latest = row.latest {
            Text("Installing \(latest)…").foregroundStyle(Theme.link)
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

    @ViewBuilder private func trailing(_ row: BoxUpdate.Row) -> some View {
        if loadFailed {
            EmptyView()
        } else if row.updating {
            ProgressView().controlSize(.small).tint(Theme.muted)
        } else if restarting {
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
            .buttonStyle(CapsuleButtonStyle()).disabled(busy || device?.running != true)
            .accessibilityIdentifier("update-\(target)")
    }

    // MARK: State, footnote and action

    /// Under the rows: what is happening, how it ended, or why nothing can be done.
    private var state: AnyView? {
        if loadFailed {
            return AnyView(StateLine(icon: nil, title: nil, text: String(localized: "\(label) can't be reached right now. Try again when it is online.")))
        }
        if restarting {
            return AnyView(StateLine(icon: .spinner, title: String(localized: "Updating, restarting…"), text: String(localized: "Tasks on \(label) wait until it reconnects.")))
        }
        if ended == false {
            return AnyView(StateLine(icon: .image("lucide-triangle-alert", Theme.attention), title: String(localized: "\(label) didn't come back"),
                                     text: String(localized: "Nuphos has not reconnected 5 minutes after the update started. Resume it to start it again.")))
        }
        if let running {
            let cli = name(running.id)
            return AnyView(StateLine(icon: .spinner, title: String(localized: "Restarting \(cli)…"),
                                     text: String(localized: "\(cli) Tasks on \(label) wait until it is back. Other Tasks are not interrupted.")))
        }
        if let failed = rows.first(where: { $0.error != nil }) {
            let cli = name(failed.id)
            return AnyView(StateLine(icon: .image("lucide-triangle-alert", Theme.attention), title: String(localized: "Couldn't update \(cli)"),
                                     text: String(localized: "\(cli) is still \(failed.current ?? "—"). Other CLIs, Nuphos and Tasks on other CLIs were not affected. Try again.")))
        }
        if let updated, let row = rows.first(where: { $0.id == updated }) {
            let cli = name(updated)
            return AnyView(StateLine(icon: .image("lucide-circle-check", Theme.success), title: String(localized: "\(cli) updated"),
                                     text: String(localized: "Send a message to continue a \(cli) Task that stopped. New Tasks use \(row.current ?? "—").")))
        }
        if ended == true || (update != nil && outdated.isEmpty) {
            return AnyView(StateLine(icon: .image("lucide-circle-check", Theme.success), title: String(localized: "Up to date"),
                                     text: String(localized: "Nuphos and its CLIs are on the latest version.")))
        }
        if !mayUpdate, !outdated.isEmpty {
            return AnyView(StateLine(icon: .image("lucide-rotate-cw", Theme.link), title: String(localized: "Updates available"),
                                     text: String(localized: "Ask a team administrator to update this computer.")))
        }
        return nil
    }

    /// Which Tasks an Update stops, while there is one to choose.
    private var footnote: String? {
        guard mayUpdate, !busy, ended != false, !outdated.isEmpty, update?.targets != nil else { return nil }
        if outdated.count == 1, let only = outdated.first, only.id != BoxUpdate.runtime {
            let others = rows.filter { $0.id != only.id && $0.id != BoxUpdate.runtime }.map { name($0.id) }
            return others.isEmpty
                ? String(localized: "Restarts only \(name(only.id)).")
                : String(localized: "Restarts only \(name(only.id)). \(others.formatted(.list(type: .and))) and their Tasks keep running.")
        }
        return String(localized: "Updating one CLI restarts only that CLI: only its running Tasks stop. Nuphos runtime and Update all restart Nuphos and stop every running Task on \(label).")
    }

    /// Update all when it does more than one row's Update, Resume when the Box did not come back.
    private var action: AnyView? {
        guard mayUpdate else { return nil }
        if ended == false, !restarting {
            return AnyView(Button(resuming ? "Resuming…" : "Resume") { Task { await resume() } }
                .buttonStyle(DesignPrimaryButtonStyle(minimumHeight: 50)).frame(maxWidth: .infinity).disabled(resuming)
                .accessibilityIdentifier("box-resume"))
        }
        if restarting {
            return AnyView(Button {} label: { Text("Updating…").frame(maxWidth: .infinity) }
                .buttonStyle(DesignPrimaryButtonStyle(minimumHeight: 50)).disabled(true))
        }
        // Where the backend can only update everything, Update all is the one Update.
        guard outdated.count >= (update?.targets == nil ? 1 : 2) else { return nil }
        return AnyView(Button { confirming = BoxUpdate.all } label: { Text("Update all").frame(maxWidth: .infinity) }
            .buttonStyle(DesignPrimaryButtonStyle(minimumHeight: 50))
            .disabled(busy || device?.running != true)
            .accessibilityIdentifier("box-update-all"))
    }

    // MARK: Confirmation

    private var confirmTitle: String {
        switch confirming {
        case BoxUpdate.all: String(localized: "Update all on \(label)?")
        case BoxUpdate.runtime: String(localized: "Update Nuphos runtime?")
        case let target?: String(localized: "Update \(name(target))?")
        case nil: ""
        }
    }

    private func confirmMessage(_ target: String) -> String {
        let latest = rows.first { $0.id == target }?.latest ?? ""
        let runtime = rows.first { $0.id == BoxUpdate.runtime }?.latest ?? ""
        switch target {
        case BoxUpdate.all:
            // Names the Nuphos version only when it changes.
            guard rows.first(where: { $0.id == BoxUpdate.runtime })?.newer == true else {
                return String(localized: "Installs every CLI update and restarts Nuphos on \(label) now. Every Task running on this Box stops where it is. Send a message to continue a stopped Task.")
            }
            return String(localized: "Installs Nuphos \(runtime) and every CLI update, and restarts Nuphos on \(label) now. Every Task running on this Box stops where it is. Send a message to continue a stopped Task.")
        case BoxUpdate.runtime:
            return String(localized: "Restarts Nuphos on \(label) now to install \(latest). Every Task running on this Box stops where it is. Send a message to continue a stopped Task. CLIs are not changed.")
        default:
            let cli = name(target)
            return String(localized: "Restarts \(cli) on \(label) now to install \(latest). A \(cli) Task running now stops where it is; other Tasks keep running. Send a message to continue a stopped Task.")
        }
    }

    // MARK: Requests

    private func load() async {
        do {
            let status: BoxUpdate.Status = try await WorkspaceAPI.request(path + "/status", token: store.token)
            update = status.runtimeUpdate
            loadFailed = status.runtimeUpdate == nil
        } catch {
            loadFailed = update == nil
        }
    }

    private func start(_ target: String) async {
        requesting = target
        ended = nil
        updated = nil
        defer { requesting = nil }
        do {
            // An older backend takes no target and updates everything.
            let body: JSONValue? = update?.targets == nil ? nil : .object(["target": .string(target)])
            try await AgentChatAPI.send("POST", path + "/update", token: store.token, body: body, timeout: 60)
            // The backend notes the restart, or the CLI's update, before it answers.
            async let devices: Void = store.loadAgentDevices()
            async let status: Void = load()
            _ = await (devices, status)
        } catch AgentChatAPI.Conflict.other(_, let message, _) {
            failure = message
        } catch {
            failure = error.localizedDescription
        }
    }

    /// Nuphos is back with its new versions and models, or it did not come back in time.
    private func finish() async {
        ended = device?.online == true
        async let versions: Void = load()
        async let runtimes: Void = store.loadRuntimes()
        _ = await (versions, runtimes)
    }

    /// Starts the host of a Box that did not come back, as the Runtimes page resumes a paused one.
    private func resume() async {
        resuming = true
        defer { resuming = false }
        do {
            _ = try await AgentChatAPI.send(
                "POST", NewBox.resumePath(deviceId: deviceId), query: [URLQueryItem(name: "teamId", value: team.id)],
                token: store.token, body: JSONValue?.none, timeout: 60)
            ended = nil
            await store.loadAgentDevices()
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
