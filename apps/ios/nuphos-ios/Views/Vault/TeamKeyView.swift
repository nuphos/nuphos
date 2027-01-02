import SwiftUI

/// Account → team → Team key. Creating or rotating the key and its recovery code stay on a computer. It shows
/// only names and public key fingerprints, so unlike the Vault it needs no privacy cover.
struct TeamKeyView: View {
    let team: Team
    private let token: String
    private let userId: String
    @State private var store: TeamKeyStore
    @State private var approving: TeamKeyAPI.Recipient?
    @State private var showVault = false
    @State private var busy = false
    @State private var actionError: String?

    init(team: Team, token: String, userId: String) {
        self.team = team
        self.token = token
        self.userId = userId
        _store = State(initialValue: TeamKeyStore(token: token, teamId: team.id, userId: userId))
    }

    var body: some View {
        List {
            if let actionError {
                Section { Text(actionError).foregroundStyle(Theme.attention).accessibilityIdentifier("team-key-error") }
                    .listRowBackground(Theme.surface)
            }
            if let error = store.loadError {
                Section {
                    Text("Couldn’t load the team key. \(error)").foregroundStyle(Theme.body)
                    Button("Retry") { Task { await store.load() } }
                }
                .listRowBackground(Theme.surface)
            } else if store.status == nil {
                Section { ProgressView().frame(maxWidth: .infinity) }.listRowBackground(Theme.surface)
            }
            if store.status != nil {
                thisDevice
                if store.status?.rotationRequired == true, store.access != .needsVersion { rotation }
                requests
                holders
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Team key")
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("team-key")
        // An open page notices an approval or a new request by itself.
        .task {
            while !Task.isCancelled {
                await store.load()
                try? await Task.sleep(for: .seconds(10))
            }
        }
        .refreshable { await store.load() }
        .navigationDestination(isPresented: $showVault) { VaultView(token: token, userId: userId) }
        .sheet(item: $approving) { recipient in
            TeamKeyApproval(recipient: recipient) {
                try await store.approve(recipient, code: $0)
                await store.load()
            }
        }
    }

    private var thisDevice: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                switch store.access {
                case .noTeamKey:
                    headline("This team has no team key yet.")
                    note(team.isAdministrator
                        ? "Create it in Nuphos on a computer in your Vault."
                        : "A team administrator creates it. You can then request access.")
                case .needsVault:
                    headline("This device doesn’t have the team key.")
                    note("It must be in your Vault first. Set it up there and approve it from a device you already use.")
                    action("Open Vault") { showVault = true }
                case .canRequest:
                    headline("This device doesn’t have the team key.")
                    note("Request access, then ask a team administrator to approve this device.")
                    action("Request access") { run { try await store.request() } }
                case .waiting:
                    headline("This device is waiting for the team key.")
                    note("A team administrator approves it with this code, read from this screen:")
                    if let code = store.code {
                        Text(code).font(.system(size: 15, design: .monospaced)).foregroundStyle(Theme.heading)
                            .textSelection(.enabled).accessibilityIdentifier("team-key-code")
                    }
                    if let mine = store.mine { action("Cancel request") { run { try await store.remove(mine) } } }
                case .needsVersion: needsVersion
                case .unchecked:
                    headline("This device was approved.")
                    note("Unlock your Vault to check the team key.")
                    action("Check the team key") { run { try await store.check() } }
                case .holds:
                    headline("This device holds the team key.")
                case .incomplete:
                    headline("This device doesn’t have the team key.")
                    note("This device was approved but can’t open the team key. Remove it, then request access again.")
                    if let mine = store.mine { action("Remove") { run { try await store.remove(mine) } } }
                }
            }
            .padding(.vertical, 2)
        } footer: {
            // Nothing in this app turns encryption on, and holding the key must not read as if it had.
            Text("Setting up the team key does not turn on end-to-end encryption.")
        }
        .listRowBackground(Theme.surface)
    }

    private var rotation: some View {
        Section { VStack(alignment: .leading, spacing: 6) { needsVersion }.padding(.vertical, 2) }
            .listRowBackground(Theme.surface)
    }

    @ViewBuilder private var needsVersion: some View {
        headline("The team key needs a new version.").foregroundStyle(Theme.warning)
        note("Rotate it in Nuphos on a computer that holds the team key.")
    }

    @ViewBuilder private var requests: some View {
        if !store.requests.isEmpty {
            Section {
                ForEach(store.requests) { recipient in
                    row(recipient) {
                        HStack(spacing: 8) {
                            if team.isAdministrator, store.access == .holds {
                                Button("Approve…") { approving = recipient }
                                    .accessibilityIdentifier("team-key-approve-\(recipient.id)")
                            }
                            if team.isAdministrator || recipient.userId == userId {
                                Button(recipient.userId == userId ? "Cancel request" : "Decline") {
                                    run { try await store.remove(recipient) }
                                }
                                .accessibilityIdentifier("team-key-decline-\(recipient.id)")
                            }
                        }
                        .buttonStyle(.bordered).controlSize(.small).disabled(busy)
                    }
                }
            } header: { Text("Access requests") } footer: {
                Text("Only a team administrator can approve, on a device that holds the team key. Nuphos never receives the key in readable form.")
            }
            .listRowBackground(Theme.surface)
        }
    }

    @ViewBuilder private var holders: some View {
        if !store.holders.isEmpty {
            Section("Devices with the team key") {
                ForEach(store.holders) { recipient in row(recipient) {} }
            }
            .listRowBackground(Theme.surface)
        }
    }

    private func row(_ recipient: TeamKeyAPI.Recipient, @ViewBuilder below: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(recipient.name).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                if recipient.id == store.mine?.id { badge("This device") } else if recipient.computer == true { badge("Computer") }
                if recipient.state == .pending { badge("Waiting for approval", color: Theme.warning) }
            }
            Text(store.members[recipient.userId] ?? String(localized: "Unknown member"))
                .font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(1)
            fingerprint(recipient)
            below()
        }
        .padding(.vertical, 2)
    }

    private func headline(_ text: LocalizedStringKey) -> Text {
        Text(text).font(.system(size: 15, weight: .medium))
    }

    private func note(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.system(size: 13)).foregroundStyle(Theme.muted)
    }

    private func fingerprint(_ recipient: TeamKeyAPI.Recipient) -> some View {
        Text(store.fingerprint(of: recipient)).font(.system(size: 13, design: .monospaced)).foregroundStyle(Theme.heading)
    }

    private func action(_ title: LocalizedStringKey, _ perform: @escaping () -> Void) -> some View {
        Button(title, action: perform).buttonStyle(.bordered).controlSize(.small).disabled(busy)
    }

    private func badge(_ title: LocalizedStringKey, color: Color = Theme.brandText) -> some View {
        Text(title)
            .font(.system(size: 11, weight: .medium)).foregroundStyle(color)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            .fixedSize()
    }

    /// Reads the state again whether or not `work` succeeded: a refusal usually means it changed.
    private func run(_ work: @escaping () async throws -> Void) {
        busy = true
        actionError = nil
        Task {
            defer { busy = false }
            do { try await work() } catch VaultDeviceKey.Failure.cancelled {} catch { actionError = error.localizedDescription }
            await store.load()
        }
    }
}

/// Asks for the code the waiting device shows, and stays open with the reason when it was not approved.
private struct TeamKeyApproval: View {
    let recipient: TeamKeyAPI.Recipient
    let approve: (String) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Code shown on \(recipient.name)", text: $code, axis: .vertical)
                        .font(.system(.body, design: .monospaced)).foregroundStyle(Theme.heading)
                        .textInputAutocapitalization(.characters).autocorrectionDisabled()
                        .accessibilityIdentifier("team-key-approval-code")
                        .onChange(of: code) { error = nil }
                    if let error {
                        Text(error).foregroundStyle(Theme.attention).accessibilityIdentifier("team-key-approval-error")
                    }
                } header: {
                    Text("Type the code \(recipient.name) shows while it waits. Read it on that device, or over your own SSH connection: a code from a message does not count. Approving gives it the team key, so it can read all end-to-end encrypted content in this team.")
                        .textCase(nil)
                } footer: {
                    Text("You can’t undo what a device has already read. Removing it later stops future access only.")
                }
                .listRowBackground(Theme.surface)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Approve device?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Approve", action: send)
                        .disabled(busy || code.allSatisfy(\.isWhitespace)).accessibilityIdentifier("team-key-approve-confirm")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(busy)
    }

    private func send() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await approve(code)
                dismiss()
            } catch VaultDeviceKey.Failure.cancelled {} catch { self.error = error.localizedDescription }
        }
    }
}
