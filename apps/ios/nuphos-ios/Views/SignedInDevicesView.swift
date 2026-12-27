import SwiftUI

/// Account → Devices & AI tools: where the account is signed in and the AI tools
/// connected to it, with a way to end each. Matches Desktop's
/// `SignedInDevicesSection` and `ConnectedToolsSection`.
struct SignedInDevicesView: View {
    @Environment(AuthSession.self) private var session
    /// Signs out so the user can sign back in with a session.
    let onSignOut: () -> Void

    private enum Load: Equatable {
        case loading
        case ready([SignInSession])
        /// A sign-in from before sessions: it works, but has no session to manage from.
        case signInAgain
        case failed(String)
    }

    private enum ToolsLoad: Equatable {
        case loading
        case ready([ConnectedTools.Row])
        /// A backend from before the list, or a sign-in that may not read it.
        case hidden
        case failed
    }

    private enum Target: Equatable {
        case one(SignInSession)
        case others
        case tool(ConnectedTools.Row)
    }

    @State private var load = Load.loading
    @State private var busy = false
    @State private var confirming: Target?
    @State private var actionError: String?
    @State private var tools = ToolsLoad.loading
    @State private var disconnecting: String?
    @State private var disconnectError: String?

    private var sessions: [SignInSession] {
        if case .ready(let sessions) = load { return sessions }
        return []
    }

    var body: some View {
        List {
            switch load {
            case .loading:
                Section { ProgressView().frame(maxWidth: .infinity) } header: { devicesHeader } footer: { description }
                    .listRowBackground(Theme.surface)
            case .signInAgain:
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Sign in again to manage your devices.").foregroundStyle(Theme.heading)
                        Text("This device signed in before device management existed.")
                            .font(.footnote).foregroundStyle(Theme.muted)
                    }
                    .padding(.vertical, 4)
                    Button("Sign out and sign in again", action: onSignOut)
                } header: { devicesHeader } footer: { description }
                .listRowBackground(Theme.surface)
            case .failed(let message):
                Section {
                    Text("Couldn’t load your signed-in devices. \(message)").foregroundStyle(Theme.body)
                    Button("Retry") { Task { await refreshDevices() } }
                } header: { devicesHeader }
                .listRowBackground(Theme.surface)
            case .ready(let sessions):
                Section {
                    ForEach(sessions) { row($0) }
                } header: { devicesHeader } footer: { description }
                .listRowBackground(Theme.surface)
                if sessions.contains(where: { !$0.isCurrent }) {
                    Section {
                        Button("Sign out all other devices", role: .destructive) { confirming = .others }
                            .disabled(busy)
                    } footer: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Connected AI tools stay connected.")
                            if let actionError { Text(actionError).foregroundStyle(.red) }
                        }
                    }
                    .listRowBackground(Theme.surface)
                }
            }
            if load != .signInAgain, tools != .hidden { toolsSection }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Devices & AI tools")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await refresh() }
        .refreshable { await refresh() }
        .confirmationDialog(confirmTitle, isPresented: confirmingShown, titleVisibility: .visible, presenting: confirming) { target in
            if case .tool(let tool) = target {
                Button("Disconnect", role: .destructive) { Task { await disconnect(tool) } }
            } else {
                Button("Sign out", role: .destructive) { Task { await signOut(target) } }
            }
            Button("Cancel", role: .cancel) {}
        } message: { target in
            switch target {
            case .one: Text("That device will need to sign in again.")
            case .others: Text("Every device except this one will need to sign in again. Connected AI tools stay connected.")
            case .tool(let tool): Text(ConnectedTools.disconnectMessage(tool))
            }
        }
    }

    private var devicesHeader: some View { Text("Signed-in devices") }

    private var toolsSection: some View {
        Section {
            switch tools {
            case .ready(let rows) where rows.isEmpty:
                Text("No connected AI tools").foregroundStyle(Theme.body)
            case .ready(let rows):
                ForEach(rows) { toolRow($0) }
            case .failed:
                Text("Couldn’t load your connected AI tools.").foregroundStyle(Theme.body)
                Button("Retry") {
                    tools = .loading
                    Task { await refreshTools() }
                }
            case .loading, .hidden:
                ProgressView().frame(maxWidth: .infinity)
            }
        } header: {
            Text("Connected AI tools")
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if let disconnectError { Text(disconnectError).foregroundStyle(.red) }
                Text("AI tools that can use your Nuphos account. Unused connections end after 30 days.")
            }
        }
        .listRowBackground(Theme.surface)
    }

    private func toolRow(_ tool: ConnectedTools.Row) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(tool.name)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.heading)
                    .lineLimit(1)
                Group {
                    if let place = tool.place { Text(place).lineLimit(1) }
                    ForEach(ConnectedTools.activity(tool), id: \.self) { Text($0) }
                }
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
            Button(disconnecting == tool.id ? "Disconnecting…" : "Disconnect") { confirming = .tool(tool) }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(disconnecting != nil)
                .fixedSize()
        }
        .padding(.vertical, 2)
    }

    private var description: some View {
        Text("Where your account is signed in. Sign out anything you don’t recognize. Then turn on two-factor authentication if it is off, and secure the email or social account you use to sign in.")
    }

    private func row(_ device: SignInSession) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(SignInSessions.device(device))
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Theme.heading)
                        .lineLimit(1)
                    if device.isCurrent {
                        Text("This device")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(Theme.brandText)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Theme.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
                            .fixedSize()
                    }
                }
                Group {
                    Text(SignInSessions.place(device))
                    Text(SignInSessions.activity(device))
                }
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
            }
            Spacer(minLength: 0)
            if !device.isCurrent {
                Button("Sign out") { confirming = .one(device) }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(busy)
            }
        }
        .padding(.vertical, 2)
    }

    private var confirmTitle: String {
        switch confirming {
        case .one(let device): String(localized: "Sign out \(SignInSessions.device(device))?")
        case .others: String(localized: "Sign out all other devices?")
        case .tool(let tool): String(localized: "Disconnect \(tool.name)?")
        case nil: ""
        }
    }

    private var confirmingShown: Binding<Bool> {
        Binding { confirming != nil } set: { if !$0 { confirming = nil } }
    }

    private func refresh() async {
        async let devices: Void = refreshDevices()
        async let connected: Void = refreshTools()
        _ = await (devices, connected)
    }

    private func refreshTools() async {
        guard let token = session.token else { return }
        do {
            guard let listed = try await AccountAPI.connectedTools(token: token) else {
                tools = .hidden
                return
            }
            tools = .ready(ConnectedTools.rows(listed))
        } catch NuphosAPI.Failure.sessionRequired {
            tools = .hidden
        } catch {
            guard !Task.isCancelled else { return }
            // A list already on screen stays.
            if case .ready = tools { return }
            tools = .failed
        }
    }

    private func disconnect(_ tool: ConnectedTools.Row) async {
        guard let token = session.token else { return }
        disconnecting = tool.id
        disconnectError = nil
        defer { disconnecting = nil }
        do {
            try await AccountAPI.disconnectTool(id: tool.id, token: token)
            if case .ready(let rows) = tools { tools = .ready(rows.filter { $0.id != tool.id }) }
        } catch {
            disconnectError = String(localized: "Couldn’t disconnect \(tool.name). Try again.")
        }
        await refreshTools()
    }

    private func refreshDevices() async {
        guard let token = session.token else { return }
        do {
            load = .ready(SignInSessions.sorted(try await AccountAPI.signInSessions(token: token)))
        } catch NuphosAPI.Failure.sessionRequired {
            load = .signInAgain
        } catch {
            // A cancelled request throws URLError(.cancelled), not CancellationError (#3620).
            guard !Task.isCancelled else { return }
            load = .failed(error.localizedDescription)
        }
    }

    private func signOut(_ target: Target) async {
        guard let token = session.token else { return }
        busy = true
        actionError = nil
        defer { busy = false }
        do {
            switch target {
            case .one(let device): try await AccountAPI.signOutSession(id: device.id, token: token)
            case .others: _ = try await AccountAPI.signOutOtherSessions(token: token)
            case .tool: return
            }
        } catch {
            actionError = String(localized: "Could not sign out. \(error.localizedDescription)")
        }
        await refreshDevices()
    }
}
