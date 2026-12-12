import SwiftUI

/// A Box's versions and its Update, from its section on the Runtimes page (#6794). Update is
/// for a team administrator who manages the Box, as on Desktop; the backend checks both.
struct BoxVersionsView: View {
    @Environment(AgentStore.self) private var store
    let team: Team
    let deviceId: String
    /// Any runtime on the Box: each reports, and updates, the same host.
    let runtimeId: String
    @State private var update: BoxUpdate.Status.Update?
    @State private var loadFailed = false
    @State private var requesting = false
    @State private var confirming = false
    @State private var failure: String?
    /// How the last update ended, once its host is back or the backend gave up on it.
    @State private var ended: Bool?

    private var device: AgentDevice? { store.agentDevices.first { $0.deviceId == deviceId } }
    private var updating: Bool { requesting || device?.box?.updateStartedAt != nil }
    private var path: String { BoxUpdate.path(teamId: team.id, runtimeId: runtimeId) }

    var body: some View {
        Form {
            Section("Versions") {
                if let update {
                    ForEach(BoxUpdate.rows(update)) { row in
                        LabeledContent(row.id == BoxUpdate.runtime ? String(localized: "Nuphos runtime") : RuntimeInstance.Provider.name(row.id)) {
                            HStack(spacing: 4) {
                                Text(verbatim: row.current ?? "—")
                                if row.newer, let latest = row.latest {
                                    Text(verbatim: "→ \(latest)").foregroundStyle(Theme.attention)
                                }
                            }
                            .monospacedDigit()
                        }
                    }
                } else if loadFailed {
                    Text("Versions are unavailable while the computer is offline.").foregroundStyle(Theme.muted)
                } else {
                    ProgressView().tint(Theme.muted)
                }
            }
            Section {
                if updating {
                    HStack(spacing: 12) {
                        ProgressView().controlSize(.small).tint(Theme.muted)
                        Text("Updating, restarting…").foregroundStyle(Theme.muted)
                    }
                } else if let ended {
                    Label(ended ? "Updated. New models are available now." : "The computer did not come back after the update. Try again.",
                          image: ended ? "lucide-circle-check" : "lucide-triangle-alert")
                        .foregroundStyle(ended ? Theme.heading : Theme.attention)
                }
                if team.isAdministrator, device?.canManage == true {
                    Button("Update") { confirming = true }
                        .disabled(updating || device?.running != true)
                        .accessibilityIdentifier("box-update")
                } else {
                    Text("Ask a team administrator to update this computer.").foregroundStyle(Theme.muted)
                }
            } footer: {
                Text("Update installs the newest version of each, then restarts this computer's runtimes so they offer the newest models.")
            }
        }
        .navigationTitle("Versions")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        // The list under this page stops reading while it is covered, and the restart shows in it.
        .task { await store.pollAgentDevices() }
        .onChange(of: device?.box?.updateStartedAt) { before, now in
            if before != nil, now == nil { Task { await finish() } }
        }
        .alert("Update \(device?.label ?? "")?", isPresented: $confirming) {
            Button("Update") { Task { await start() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Replies running on this computer stop while it restarts.")
        }
        .alert(
            "Couldn't update",
            isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
            presenting: failure
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { Text($0) }
    }

    private func load() async {
        do {
            let status: BoxUpdate.Status = try await WorkspaceAPI.request(path + "/status", token: store.token)
            update = status.runtimeUpdate
            loadFailed = status.runtimeUpdate == nil
        } catch {
            loadFailed = update == nil
        }
    }

    private func start() async {
        requesting = true
        ended = nil
        defer { requesting = false }
        do {
            try await AgentChatAPI.send("POST", path + "/update", token: store.token, body: JSONValue?.none, timeout: 60)
            // The backend notes the restart on the Box before it answers, so the list now shows it.
            await store.loadAgentDevices()
        } catch AgentChatAPI.Conflict.other(_, let message, _) {
            failure = message
        } catch {
            failure = error.localizedDescription
        }
    }

    /// The host is back with its new versions and models, or it did not come back in time.
    private func finish() async {
        ended = device?.online == true
        async let versions: Void = load()
        async let runtimes: Void = store.loadRuntimes()
        _ = await (versions, runtimes)
    }
}
