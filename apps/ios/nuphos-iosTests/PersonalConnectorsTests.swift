import Foundation
import Testing
@testable import nuphos_ios

struct PersonalConnectorsTests {
    private static func decode(_ json: String) throws -> [PersonalCredential] {
        try JSONDecoder().decode([PersonalCredential].self, from: Data(json.utf8))
    }

    @Test static func listsTheDesktopProvidersInOrder() {
        #expect(PersonalConnector.providers.map(\.key) == [
            "github", "linear", "gmail", "google-drive", "google-calendar",
            "google-sheets", "google-docs", "google-slides",
            "outlook", "outlook-calendar", "onedrive", "microsoft-teams",
        ])
        #expect(PersonalConnector.providers.map(\.title) == [
            "GitHub", "Linear", "Gmail", "Google Drive", "Google Calendar",
            "Google Sheets", "Google Docs", "Google Slides",
            "Outlook", "Outlook Calendar", "OneDrive", "Microsoft Teams",
        ])
    }

    /// The lists kept by hand stay in step: every personal tool onboarding offers can be managed
    /// here, and every Google provider shares the team's Google grant.
    @Test static func coversOnboardingsPersonalToolsAndEveryGoogleProvider() {
        let keys = Set(PersonalConnector.providers.map(\.key))
        let onboarding = Set(OnboardingConnectors.tools.filter { $0.kind == .personal }.map(\.key))
        #expect(onboarding.isSubset(of: keys), "missing \(onboarding.subtracting(keys).sorted())")
        let google = Set(keys.filter { $0 == "gmail" || $0.hasPrefix("google-") })
        #expect(google == PersonalConnector.google)
        #expect(PersonalConnector.google.isSubset(of: keys) && PersonalConnector.microsoft.isSubset(of: keys))
    }

    @Test static func keepsATeamScopedAccountToItsOwnTeam() throws {
        let credentials = try decode(#"""
        [{"id":"c1","provider":"gmail","login":"ada@example.com","workspaceName":"Northwind","teamId":"team-a","connectedAt":"2026-01-01T00:00:00Z"},
         {"id":"c2","provider":"gmail","login":"ada@other.example","workspaceName":"Other","teamId":"team-b","connectedAt":"2026-01-01T00:00:00Z"},
         {"id":"c3","provider":"outlook","login":"ada@contoso.example","workspaceName":null,"teamId":"team-b","connectedAt":"2026-01-01T00:00:00Z"},
         {"id":"c4","provider":"github","login":"ada","workspaceName":null,"connectedAt":"2026-01-01T00:00:00Z"},
         {"id":"c5","provider":"github","login":"ada-work","workspaceName":null,"teamId":"team-b","connectedAt":"2026-01-01T00:00:00Z"}]
        """#)
        #expect(PersonalConnector.accounts(credentials, provider: "gmail", teamId: "team-a").map(\.id) == ["c1"])
        #expect(PersonalConnector.accounts(credentials, provider: "outlook", teamId: "team-a").isEmpty)
        #expect(PersonalConnector.accounts(credentials, provider: "outlook", teamId: "team-b").map(\.id) == ["c3"])
        // GitHub and Linear accounts are the member's in every team.
        #expect(PersonalConnector.accounts(credentials, provider: "github", teamId: "team-a").map(\.id) == ["c4", "c5"])
    }

    @Test static func readsTheReconnectStatus() throws {
        let credentials = try decode(#"""
        [{"id":"c1","provider":"linear","login":"ada","workspaceName":"Northwind","connectedAt":"2026-01-01T00:00:00Z"},
         {"id":"c2","provider":"linear","login":"bea","workspaceName":null,"connectedAt":"2026-01-01T00:00:00Z","status":"connected"},
         {"id":"c3","provider":"gmail","login":"cy@example.com","workspaceName":null,"teamId":"t","connectedAt":"2026-01-01T00:00:00Z","status":"reconnect_required"}]
        """#)
        #expect(credentials.map(\.reconnectRequired) == [false, false, true])
        #expect(credentials[0].workspaceName == "Northwind")
        #expect(credentials[1].workspaceName == nil)
    }

    @Test static func waitsForTheTeamGoogleClientOnlyWhenKnownMissing() throws {
        let missing = try JSONDecoder().decode(TeamGoogleClient.self, from: Data(#"{"clientId":null}"#.utf8))
        let composio = try JSONDecoder().decode(TeamGoogleClient.self, from: Data(#"{"clientId":null,"composio":true}"#.utf8))
        let own = TeamGoogleClient(clientId: "client.apps.example")
        #expect(PersonalConnector.needsTeamGoogleClient("gmail", client: missing))
        #expect(PersonalConnector.needsTeamGoogleClient("google-calendar", client: missing))
        #expect(PersonalConnector.needsTeamGoogleClient("google-sheets", client: missing))
        #expect(!PersonalConnector.needsTeamGoogleClient("gmail", client: composio))
        #expect(!PersonalConnector.needsTeamGoogleClient("gmail", client: own))
        #expect(!PersonalConnector.needsTeamGoogleClient("gmail", client: nil))
        #expect(!PersonalConnector.needsTeamGoogleClient("github", client: missing))
        #expect(!PersonalConnector.needsTeamGoogleClient("outlook", client: missing))
    }

    /// The backend for `forgetsTheLastTeamsGoogleClient`: team-a has a Google client, team-b answers late without one.
    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var askedTeamB = false
        override class func canInit(with request: URLRequest) -> Bool {
            guard let path = request.url?.path else { return false }
            return path.hasSuffix("/personal-credentials") || path.hasSuffix("/google-oauth-client")
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            var body = #"{"credentials":[]}"#
            if url.path.contains("/teams/team-a/") { body = #"{"clientId":"a.apps.example"}"# }
            if url.path.contains("/teams/team-b/") {
                Self.askedTeamB = true
                Thread.sleep(forTimeInterval: 0.5)
                body = #"{"clientId":null}"#
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    @Test @MainActor static func forgetsTheLastTeamsGoogleClient() async throws {
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }
        let store = ConnectorsStore(token: "test")
        await store.loadPersonal(teamId: "team-a")
        #expect(store.googleClient == TeamGoogleClient(clientId: "a.apps.example"))

        let switching = Task { await store.loadPersonal(teamId: "team-b") }
        for _ in 0..<200 where !Backend.askedTeamB { try await Task.sleep(for: .milliseconds(10)) }
        try #require(Backend.askedTeamB)
        // While team-b's answer is on its way, team-a's client must not gate Google Connect.
        #expect(store.googleClient == nil)
        await switching.value
        #expect(store.googleClient == TeamGoogleClient(clientId: nil))
    }

    /// The backend for `spinsOnlyTheAccountBeingReconnected`: holds the sign-in's start, then refuses it.
    private final class SlowStart: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var asked = false
        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.path.hasSuffix("/personal-credentials/github/start") == true
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            Self.asked = true
            Thread.sleep(forTimeInterval: 0.5)
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 500, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"error":"unavailable"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    @Test @MainActor static func spinsOnlyTheAccountBeingReconnected() async throws {
        URLProtocol.registerClass(SlowStart.self)
        defer { URLProtocol.unregisterClass(SlowStart.self) }
        let store = ConnectorsStore(token: "test")
        let reconnect = Task { await store.connectPersonal(provider: "github", teamId: "team-a", reconnecting: "c2") }
        for _ in 0..<200 where !SlowStart.asked { try await Task.sleep(for: .milliseconds(10)) }
        try #require(SlowStart.asked)
        // ada-work's Reconnect is running: neither ada's Reconnect nor Connect another account spins.
        #expect(store.connecting == ConnectorsStore.personalKey("github", account: "c2"))
        #expect(store.connecting != ConnectorsStore.personalKey("github", account: "c1"))
        #expect(store.connecting != ConnectorsStore.personalKey("github"))
        #expect(await reconnect.value == false)
        #expect(store.connecting == nil)
    }

    @Test static func onlyGitHubAndLinearKeepSeveralAccounts() {
        let multi = PersonalConnector.providers.map(\.key).filter(PersonalConnector.multiAccount.contains)
        #expect(multi == ["github", "linear"])
    }

    @Test static func wordsTheDisconnectByProvider() {
        #expect(PersonalConnector.disconnectCopy("github") == .account)
        #expect(PersonalConnector.disconnectCopy("linear") == .account)
        #expect(PersonalConnector.disconnectCopy("gmail") == .google)
        #expect(PersonalConnector.disconnectCopy("google-drive") == .google)
        #expect(PersonalConnector.disconnectCopy("google-slides") == .google)
        #expect(PersonalConnector.disconnectCopy("outlook") == .neutral)
        #expect(PersonalConnector.disconnectCopy("microsoft-teams") == .neutral)
    }

    /// One Google grant covers every Google service of an account in a team, so the message names
    /// no single service, in any language.
    @MainActor @Test(arguments: PersonalConnector.google.sorted())
    static func saysWhenGoogleRevokesTheGrant(_ provider: String) throws {
        let account = PersonalCredential(id: "c1", provider: provider, login: "ada@example.com", teamId: "team-a")
        let message = PersonalConnectorPage.disconnectMessage(account)
        #expect(message.contains("the last Google service for this account in this team"), "\(message)")
        for language in Bundle.main.localizations where !["en", "Base"].contains(language) {
            let path = try #require(Bundle.main.path(forResource: language, ofType: "lproj"), "No \(language).lproj")
            let text = try #require(Bundle(path: path)).localizedString(forKey: message, value: nil, table: "Localizable")
            #expect(text != message, "\(language) is untranslated")
            #expect(!text.contains("Gmail"), "\(language): \(text)")
        }
    }

    @Test static func namesTheTeamOnlyForATeamScopedDisconnect() {
        let gmail = PersonalCredential(id: "c1", provider: "gmail", login: "ada@example.com", teamId: "team-a")
        let github = PersonalCredential(id: "c2", provider: "github", login: "ada")
        #expect(PersonalConnector.deleteQuery(gmail, teamId: "team-a") == [
            URLQueryItem(name: "teamId", value: "team-a"), URLQueryItem(name: "connectionId", value: "c1"),
        ])
        #expect(PersonalConnector.deleteQuery(github, teamId: "team-a") == [URLQueryItem(name: "connectionId", value: "c2")])
    }
}
