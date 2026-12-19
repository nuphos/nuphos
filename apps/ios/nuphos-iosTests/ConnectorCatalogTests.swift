import Foundation
import Testing
@testable import nuphos_ios

struct ConnectorCatalogTests {
    private static let credentials = [
        PersonalCredential(id: "c1", provider: "github", login: "ada"),
        PersonalCredential(id: "c2", provider: "github", login: "ada-work"),
        PersonalCredential(id: "c3", provider: "gmail", login: "ada@example.com", teamId: "team-a", reconnectRequired: true),
        // Another team's Outlook grant is not connected here.
        PersonalCredential(id: "c4", provider: "outlook", login: "ada@contoso.example", teamId: "team-b"),
    ]
    private static let inventory = ConnectorInventory(json: JSONValue.parse(
        #"{"grafana":[{"id":"g1","name":"Northwind Grafana"}],"gcp":[{"serviceAccountId":"s1","label":"Prod"}]}"#
    )!)

    private static func row(_ rows: [ConnectorCatalog.Row], _ id: String) -> ConnectorCatalog.Row? {
        rows.first { $0.id == id }
    }

    @Test static func listsOwnAccountsAndTeamConnectorsTogether() throws {
        let rows = ConnectorCatalog.rows(personal: credentials, inventory: inventory, teamId: "team-a")

        let github = try #require(row(rows, "personal-github"))
        #expect(github.status == .connected && github.count == 2 && github.category == .sourceControl)
        #expect(row(rows, "personal-gmail")?.status == .reconnect)
        #expect(row(rows, "personal-outlook")?.status == .connect)
        #expect(row(rows, "team-grafana")?.status == .connected)
        #expect(row(rows, "team-aws")?.status == .connect)
        // Bound elsewhere for now: listed once bound, never offered unbound.
        #expect(row(rows, "team-gcp")?.status == .connected)
        #expect(row(rows, "team-cloudflare") == nil)
        // The member's GitHub and the team's GitHub App are two rows.
        #expect(row(rows, "team-github")?.status == .connect)

        // Accounts and connections, not services: GitHub's two, Gmail, the team's Grafana and GCP.
        #expect(ConnectorCatalog.connectedCount(rows) == 5)
        print("The catalog lists \(rows.count) services, \(ConnectorCatalog.connectedCount(rows)) connected")
    }

    @Test static func filtersByCategoryAndSearchWithReconnectFirst() {
        let rows = ConnectorCatalog.rows(personal: credentials, inventory: inventory, teamId: "team-a")

        #expect(ConnectorCatalog.categories(rows) == Connector.Category.allCases)
        let email = ConnectorCatalog.sections(rows, category: .email, search: "")
        #expect(email.map(\.category) == [.email])
        // Gmail needs reconnecting, so it leads; the rest keep the catalog's order.
        #expect(email[0].rows.map(\.key) == ["gmail", "outlook", "resend"])

        let search = ConnectorCatalog.sections(rows, category: nil, search: " Drive ")
        #expect(search.flatMap { $0.rows.map(\.id) } == ["personal-google-drive", "personal-onedrive"])
        #expect(ConnectorCatalog.sections(rows, category: .design, search: "gmail").isEmpty)
    }

    @Test static func placesEveryOwnAccountInACatalogCategory() {
        #expect(PersonalConnector.providers.map(\.category) == [
            .sourceControl, .projectManagement, .email, .document, .projectManagement,
            .document, .document, .document, .email, .projectManagement, .document, .messaging,
        ])
    }
}
