import Foundation
import Observation

/// The Connectors page's state: the team's bound connectors, and the connect
/// flows that add to them. One per signed-in session; the team it reads is
/// whatever `AgentStore` has selected.
@MainActor
@Observable
final class ConnectorsStore {
    enum Phase: Equatable {
        case idle, loading, loaded, failed(String)
    }

    private(set) var inventory: ConnectorInventory?
    private(set) var phase: Phase = .idle
    /// The connector a connect flow is currently running for: a team connector's key, or
    /// `personalKey(_:account:)` for the member's own account, so GitHub's two rows spin apart and
    /// so do two accounts' Reconnect.
    private(set) var connecting: String?
    /// Last connect failure, surfaced as an alert. Cancellation is not an error.
    var connectError: String?

    /// The member's own accounts, in every team; nil until loaded.
    private(set) var personal: [PersonalCredential]?
    private(set) var personalPhase: Phase = .idle
    /// The selected team's Google OAuth client; nil while unknown.
    private(set) var googleClient: TeamGoogleClient?
    /// The account a disconnect is running for.
    private(set) var disconnecting: String?
    /// Last disconnect failure: the provider's name and why, surfaced as an alert.
    var disconnectError: (name: String, message: String)?

    private let token: String
    private var loadedTeamId: String?
    private var loadedAt: Date?
    /// How long a reading counts as current when the page reappears. Nothing
    /// else refreshes the list now that pull-to-refresh is gone, so a stale
    /// one is re-read on appearance; a recent one is not re-fetched on every
    /// push/pop. The explicit "Try again" and connect flows always force.
    static let freshFor: TimeInterval = 60
    /// The team `googleClient` belongs to.
    private var googleClientTeamId: String?

    /// A new account is keyed by its provider; reconnecting one, by that account too.
    static func personalKey(_ provider: String, account: String? = nil) -> String {
        account.map { "personal:\(provider):\($0)" } ?? "personal:\(provider)"
    }

    init(token: String) {
        self.token = token
    }

    func load(teamId: String, force: Bool = false) async {
        let fresh = loadedAt.map { Date.now.timeIntervalSince($0) < Self.freshFor } ?? false
        guard force || loadedTeamId != teamId || inventory == nil || !fresh else { return }
        if inventory == nil || loadedTeamId != teamId { phase = .loading }
        do {
            inventory = try await ConnectorsAPI.inventory(token: token, teamId: teamId)
            loadedTeamId = teamId
            loadedAt = .now
            phase = .loaded
        } catch {
            // Cancelled: the page's next appearance loads it again (#3620).
            guard !Task.isCancelled else { return }
            phase = .failed(error.localizedDescription)
        }
    }

    /// Loads the member's own accounts and whether the team can connect Google ones, as the
    /// desktop's My connections reads them. Any member can read both.
    func loadPersonal(teamId: String) async {
        if personal == nil { personalPhase = .loading }
        // Another team's client would gate Google Connect until this one arrives.
        if googleClientTeamId != teamId {
            googleClient = nil
            googleClientTeamId = teamId
        }
        async let credentials = ConnectorsAPI.personalCredentials(token: token)
        async let client = try? ConnectorsAPI.teamGoogleClient(token: token, teamId: teamId)
        do {
            personal = try await credentials
            personalPhase = .loaded
        } catch {
            guard !Task.isCancelled else { return }
            personalPhase = .failed(error.localizedDescription)
        }
        let fetched = await client
        // A load for a team switched away from must not overwrite the new team's client.
        if googleClientTeamId == teamId { googleClient = fetched }
    }

    /// Disconnects one of the member's own accounts and reloads the list.
    func disconnectPersonal(_ account: PersonalCredential, teamId: String) async {
        guard disconnecting == nil else { return }
        disconnecting = account.id
        defer { disconnecting = nil }
        do {
            try await ConnectorsAPI.deletePersonalCredential(token: token, account: account, teamId: teamId)
        } catch {
            let name = PersonalConnector.provider(account.provider)?.title ?? account.provider
            disconnectError = (name, error.localizedDescription)
        }
        await loadPersonal(teamId: teamId)
    }

    /// Runs `connector`'s connect flow end to end and refreshes the inventory.
    /// Returns true when something was actually bound.
    @discardableResult
    func connect(_ connector: Connector, teamId: String, fields: [String: String] = [:]) async -> Bool {
        guard connecting == nil else { return false }
        connecting = connector.key
        defer { connecting = nil }

        do {
            switch connector.bind {
            case .oauth(let path, let callbackHost):
                try await runOAuth(path: path, callbackHost: callbackHost, teamId: teamId)
            case .githubApp:
                try await runGithubInstall(teamId: teamId)
            case .form(let path, _):
                try await ConnectorsAPI.bind(token: token, teamId: teamId, path: path, body: fields)
            case .desktopOnly:
                return false
            }
        } catch ConnectorOAuth.Failure.cancelled {
            return false
        } catch {
            connectError = error.localizedDescription
            return false
        }

        await load(teamId: teamId, force: true)
        return true
    }

    private func runOAuth(path: String, callbackHost: String, teamId: String) async throws {
        let pending = try await ConnectorsAPI.startOAuth(token: token, teamId: teamId, path: path)
        do {
            let query = try await ConnectorOAuth().run(url: pending.authorizeUrl, expectedHost: callbackHost)
            // A redirect carrying someone else's state is not a completion of
            // *this* flow — don't report it as one.
            guard query["state"] == pending.state else {
                throw ConnectorOAuth.Failure.provider(String(localized: "The provider came back with a mismatched request. Please try again."))
            }
            // A backend that stages grants sends a one-time code instead of
            // binding; confirming it is what creates the binding.
            if query["deferred"] == "1" {
                guard let code = query["code"], !code.isEmpty else {
                    throw ConnectorOAuth.Failure.provider(String(localized: "The provider came back without a confirmation code. Please try again."))
                }
                try await ConnectorsAPI.completeOAuth(token: token, teamId: teamId, state: pending.state, code: code)
            }
        } catch {
            // Tear the grant down server-side so the authorize URL left open
            // in the browser can't complete into a binding nobody asked for.
            await ConnectorsAPI.cancelOAuth(token: token, teamId: teamId, path: path, state: pending.state)
            throw error
        }
    }

    /// Signs in to the member's own account for `provider` (e.g. "gmail"), as the desktop's
    /// Connectors page does: the backend stages the grant and redirects to
    /// `nuphos://personal-credential?provider&state&code`, and claiming it saves the credential.
    /// Returns true when it was saved; a cancelled sign-in returns false quietly. `reconnecting` is
    /// the account whose Reconnect started it, so only that account's button spins.
    @discardableResult
    func connectPersonal(provider: String, teamId: String, reconnecting account: String? = nil) async -> Bool {
        guard connecting == nil else { return false }
        connecting = Self.personalKey(provider, account: account)
        defer { connecting = nil }

        do {
            let pending = try await ConnectorsAPI.startPersonalOAuth(token: token, provider: provider, teamId: teamId)
            let query = try await ConnectorOAuth().run(url: pending.authorizeUrl, expectedHost: "personal-credential")
            guard query["provider"] == provider, query["state"] == pending.state else {
                throw ConnectorOAuth.Failure.provider(String(localized: "The provider came back with a mismatched request. Please try again."))
            }
            guard let code = query["code"], !code.isEmpty else {
                throw ConnectorOAuth.Failure.provider(String(localized: "The provider came back without a confirmation code. Please try again."))
            }
            try await ConnectorsAPI.completePersonalOAuth(token: token, provider: provider, state: pending.state, code: code)
            return true
        } catch ConnectorOAuth.Failure.cancelled {
            return false
        } catch {
            connectError = error.localizedDescription
            return false
        }
    }

    /// GitHub hands the installation back through the redirect rather than
    /// binding server-side, so the app records it in a second call — which
    /// means the app, not the backend, has to prove the redirect belongs to
    /// the install it started. Mirrors the desktop's `handleCallback`:
    /// correlate on a per-flow `state`, then check the action and the id.
    private func runGithubInstall(teamId: String) async throws {
        let issued = try await ConnectorsAPI.githubInstallURL(token: token, teamId: teamId)
        let state = Self.freshState()

        guard var components = URLComponents(url: issued, resolvingAgainstBaseURL: false) else {
            throw ConnectorOAuth.Failure.provider(String(localized: "Could not build the GitHub install URL."))
        }
        var items = components.queryItems?.filter { $0.name != "state" } ?? []
        items.append(URLQueryItem(name: "state", value: state))
        components.queryItems = items
        guard let url = components.url else {
            throw ConnectorOAuth.Failure.provider(String(localized: "Could not build the GitHub install URL."))
        }

        let query = try await ConnectorOAuth().run(url: url, expectedHost: "github-callback")

        guard query["state"] == state else {
            throw ConnectorOAuth.Failure.provider(String(localized: "GitHub came back with a mismatched request. Please try again."))
        }
        let action = query["setup_action"] ?? "install"
        guard action == "install" || action == "update" else {
            throw ConnectorOAuth.Failure.provider(String(localized: "Unexpected GitHub setup action: \(action)."))
        }
        guard let raw = query["installation_id"],
              raw.allSatisfy(\.isASCII), raw.allSatisfy(\.isNumber),
              let installationId = Int(raw), installationId > 0
        else {
            throw ConnectorOAuth.Failure.provider(String(localized: "GitHub did not return an installation."))
        }
        try await ConnectorsAPI.bindGithubInstallation(token: token, teamId: teamId, installationId: installationId)
    }

    /// 16 random bytes, hex — the same shape the desktop's install uses.
    /// `UInt8.random` draws from `SystemRandomNumberGenerator`, the platform
    /// CSPRNG, which is what an unguessable correlation token needs.
    private static func freshState() -> String {
        (0..<16).map { _ in String(format: "%02x", UInt8.random(in: .min ... .max)) }.joined()
    }
}
