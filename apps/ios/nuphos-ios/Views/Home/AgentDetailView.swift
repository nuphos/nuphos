import SwiftUI

/// One Cloud agent's own page, like Desktop's Settings → Agent: rename it,
/// see its usage, sign it in again, disable or remove it.
struct AgentDetailView: View {
    @Environment(AuthSession.self) private var auth
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let team: Team
    let runtime: RuntimeInstance
    @State private var name: String
    @State private var busy = false
    @State private var confirmRemoval = false
    @State private var error: String?

    init(team: Team, runtime: RuntimeInstance) {
        self.team = team
        self.runtime = runtime
        _name = State(initialValue: runtime.label)
    }

    /// The list's copy, so a rename or a disable shows as soon as it lands.
    private var current: RuntimeInstance { store.runtimes.first { $0.id == runtime.id } ?? runtime }
    private var quota: RuntimeQuota? { store.quotas[runtime.id] }
    private var path: String { "teams/\(team.id)/agent-runtimes/\(runtime.id)" }

    var body: some View {
        Form {
            Section("Name") {
                TextField("Runtime name", text: $name)
                    .submitLabel(.done)
                    .onSubmit {
                        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !label.isEmpty, label != current.label { update(["label": .string(label)]) }
                    }
            }
            Section("Usage") {
                if let quota, quota.available {
                    ForEach(quota.windows, id: \.label) { window in
                        LabeledContent(window.label) {
                            HStack(spacing: 8) {
                                QuotaGauge(window: window).frame(width: 60)
                                // Each text takes the room of its widest, so the gauges stacked
                                // above one another line up and never move as the text ticks.
                                ZStack(alignment: .trailing) {
                                    Text("\(100)% left").hidden()
                                    if quota.windows.contains(where: \.isExhausted) { Text("Limit reached").hidden() }
                                    Group {
                                        if window.isExhausted { Text("Limit reached") } else { Text("\(window.leftPercent)% left") }
                                    }
                                    .foregroundStyle(window.labelTint ?? .secondary)
                                }
                                .monospacedDigit()
                                if quota.windows.contains(where: { RuntimeQuota.resetsIn($0.resetsAt) != nil }) {
                                    ZStack(alignment: .trailing) {
                                        ForEach(RuntimeQuota.widestResets, id: \.self) { Text($0).hidden() }
                                        Text(RuntimeQuota.resetsIn(window.resetsAt) ?? "").foregroundStyle(.secondary)
                                    }
                                    .monospacedDigit()
                                }
                            }
                        }
                    }
                } else {
                    Text(quota?.reason ?? String(localized: "Unavailable")).foregroundStyle(Theme.body)
                }
            }
            Section {
                if current.status == .active {
                    NavigationLink(quota?.needsSignIn == true ? "Sign In" : "Sign In Again") {
                        AgentSetupView(team: team, runtime: current)
                    }
                }
                Toggle("Enabled", isOn: Binding(
                    get: { current.status == .active },
                    set: { update(["status": .string($0 ? "active" : "disabled")]) }
                ))
            }
            Section {
                Button("Remove Runtime", role: .destructive) { confirmRemoval = true }
            }
            if let error {
                Section { Label(error, image: "lucide-triangle-alert").foregroundStyle(.red).font(.footnote) }
            }
        }
        .disabled(busy)
        .navigationTitle(current.label)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Remove \(current.label)?", isPresented: $confirmRemoval, titleVisibility: .visible) {
            Button("Remove Runtime", role: .destructive) { remove() }
        } message: {
            Text(current.kind == "managed"
                ? "This stops the runtime and permanently deletes its files and sign-in. Your tasks' history stays in Nuphos."
                : "This disconnects the runtime. Your tasks stay in Nuphos.")
        }
    }

    private func update(_ patch: [String: JSONValue]) {
        guard let token = auth.token else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let _: RuntimeInstance = try await WorkspaceAPI.request(path, token: token, method: "PATCH", body: .object(patch))
                await store.loadRuntimes()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func remove() {
        guard let token = auth.token else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await AgentChatAPI.send("DELETE", path, token: token, body: nil as JSONValue?)
                await store.loadRuntimes()
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
