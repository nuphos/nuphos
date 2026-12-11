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
            "outlook", "outlook-calendar", "onedrive", "microsoft-teams",
        ])
        #expect(PersonalConnector.providers.map(\.title) == [
            "GitHub", "Linear", "Gmail", "Google Drive", "Google Calendar",
            "Outlook", "Outlook Calendar", "OneDrive", "Microsoft Teams",
        ])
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
        #expect(!PersonalConnector.needsTeamGoogleClient("gmail", client: composio))
        #expect(!PersonalConnector.needsTeamGoogleClient("gmail", client: own))
        #expect(!PersonalConnector.needsTeamGoogleClient("gmail", client: nil))
        #expect(!PersonalConnector.needsTeamGoogleClient("github", client: missing))
        #expect(!PersonalConnector.needsTeamGoogleClient("outlook", client: missing))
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
        #expect(PersonalConnector.disconnectCopy("outlook") == .neutral)
        #expect(PersonalConnector.disconnectCopy("microsoft-teams") == .neutral)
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
