import Foundation

/// The member's own accounts, as the desktop's My connections lists them (personalCredentials.ts,
/// personalAccounts.ts): the providers are kept here, so a provider added there is added here too.
enum PersonalConnector {
    struct Provider: Identifiable, Sendable {
        let key: String
        let title: String
        let logo: String
        let summary: LocalizedStringResource
        /// Where the Connectors catalog lists it, beside the team's connectors of the same kind.
        let category: Connector.Category
        var id: String { key }
    }

    /// Every provider, in the desktop's order.
    static let providers: [Provider] = [
        Provider(key: "github", title: "GitHub", logo: "logo-github",
                 summary: "Commits, PRs and comments authored by you.", category: .sourceControl),
        Provider(key: "linear", title: "Linear", logo: "logo-linear",
                 summary: "Issues and comments authored by you.", category: .projectManagement),
        Provider(key: "gmail", title: "Gmail", logo: "logo-gmail",
                 summary: "Read, draft and send your mail.", category: .email),
        Provider(key: "google-drive", title: "Google Drive", logo: "logo-google-drive",
                 summary: "Find, read and save your own files.", category: .document),
        Provider(key: "google-calendar", title: "Google Calendar", logo: "logo-google-calendar",
                 summary: "Check your schedule and set up events.", category: .projectManagement),
        Provider(key: "google-sheets", title: "Google Sheets", logo: "logo-google-sheets",
                 summary: "Read and edit your spreadsheets.", category: .document),
        Provider(key: "google-docs", title: "Google Docs", logo: "logo-google-docs",
                 summary: "Read and edit your documents.", category: .document),
        Provider(key: "google-slides", title: "Google Slides", logo: "logo-google-slides",
                 summary: "Read and edit your presentations.", category: .document),
        Provider(key: "outlook", title: "Outlook", logo: "logo-outlook",
                 summary: "Read, draft and send your Outlook mail.", category: .email),
        Provider(key: "outlook-calendar", title: "Outlook Calendar", logo: "logo-outlook",
                 summary: "Check your Outlook schedule and set up events.", category: .projectManagement),
        Provider(key: "onedrive", title: "OneDrive", logo: "logo-onedrive",
                 summary: "Find, read and save your own OneDrive files.", category: .document),
        Provider(key: "microsoft-teams", title: "Microsoft Teams", logo: "logo-microsoft-teams",
                 summary: "Read and post your chats and channel messages. Work or school account.", category: .messaging),
    ]

    static let google: Set<String> = [
        "gmail", "google-drive", "google-calendar", "google-sheets", "google-docs", "google-slides",
    ]
    static let microsoft: Set<String> = ["outlook", "outlook-calendar", "onedrive", "microsoft-teams"]
    /// Only these keep several accounts side by side; a Google or Microsoft grant is one per team.
    static let multiAccount: Set<String> = ["github", "linear"]

    /// Google and Microsoft accounts belong to the team they were connected through.
    static func isTeamScoped(_ provider: String) -> Bool {
        google.contains(provider) || microsoft.contains(provider)
    }

    static func provider(_ key: String) -> Provider? { providers.first { $0.key == key } }

    /// Every account that applies in this team: a team-scoped grant only in its own team.
    static func accounts(_ credentials: [PersonalCredential], provider: String, teamId: String) -> [PersonalCredential] {
        credentials.filter { $0.provider == provider && (!isTeamScoped(provider) || $0.teamId == teamId) }
    }

    /// A Google account this team cannot connect yet: it has no OAuth client, nor Composio.
    /// An unknown client (not loaded) does not hold the button back.
    static func needsTeamGoogleClient(_ provider: String, client: TeamGoogleClient?) -> Bool {
        guard google.contains(provider), let client else { return false }
        return client.clientId == nil && !client.composio
    }

    enum DisconnectCopy: Equatable { case account, google, neutral }

    /// GitHub and Linear name the account, Google explains its shared grant, every other provider
    /// gets the neutral sentence.
    static func disconnectCopy(_ provider: String) -> DisconnectCopy {
        if multiAccount.contains(provider) { return .account }
        return google.contains(provider) ? .google : .neutral
    }

    /// `DELETE /personal-credentials/:provider`'s query: the team only for a team-scoped grant.
    static func deleteQuery(_ account: PersonalCredential, teamId: String) -> [URLQueryItem] {
        var items: [URLQueryItem] = []
        if isTeamScoped(account.provider) { items.append(URLQueryItem(name: "teamId", value: teamId)) }
        items.append(URLQueryItem(name: "connectionId", value: account.id))
        return items
    }
}

/// One of the member's own accounts, from `GET /personal-credentials`.
struct PersonalCredential: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let provider: String
    let login: String
    let workspaceName: String?
    let teamId: String?
    let reconnectRequired: Bool

    private enum CodingKeys: String, CodingKey { case id, provider, login, workspaceName, teamId, status }

    init(id: String, provider: String, login: String, workspaceName: String? = nil, teamId: String? = nil, reconnectRequired: Bool = false) {
        self.id = id
        self.provider = provider
        self.login = login
        self.workspaceName = workspaceName
        self.teamId = teamId
        self.reconnectRequired = reconnectRequired
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        provider = try c.decode(String.self, forKey: .provider)
        login = try c.decode(String.self, forKey: .login)
        workspaceName = try c.decodeIfPresent(String.self, forKey: .workspaceName)
        teamId = try c.decodeIfPresent(String.self, forKey: .teamId)
        reconnectRequired = try c.decodeIfPresent(String.self, forKey: .status) == "reconnect_required"
    }
}

/// `GET /teams/:id/google-oauth-client`: whether the team can connect Google accounts.
struct TeamGoogleClient: Decodable, Equatable, Sendable {
    let clientId: String?
    let composio: Bool

    private enum CodingKeys: String, CodingKey { case clientId, composio }

    init(clientId: String?, composio: Bool = false) {
        self.clientId = clientId
        self.composio = composio
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        clientId = try c.decodeIfPresent(String.self, forKey: .clientId)
        composio = try c.decodeIfPresent(Bool.self, forKey: .composio) ?? false
    }
}
