import Foundation

enum CredentialScope: Identifiable {
    case credentials, devices

    var id: Self { self }

    func includes(_ selectionKey: String) -> Bool {
        (selectionKey == "deviceIds") == (self == .devices)
    }
}

/// The credentials (IAM) a conversation may use — `GET /agent/credential-options`
/// on the way in, `credentialAccess` (`AgentCredentialSelection`) on the way
/// out. One table drives both, so a new provider is one row.
struct CredentialCatalog: Equatable, Sendable {
    struct Provider: Identifiable, Equatable, Sendable {
        /// Key in the options response (`awsRoles`).
        let optionsKey: String
        /// Key in the selection payload (`awsRoleIds`).
        let selectionKey: String
        let title: String
        /// Asset catalog image (`Logos/`), the desktop's `CloudLogo` mark.
        let logo: String
        let idKey: String
        /// Fields tried in order for the primary label.
        let labelKeys: [String]
        /// Fields tried in order for the secondary line.
        let detailKeys: [String]
        /// SF Symbol shown instead of `logo` for rows with no brand mark.
        var symbol: String? = nil

        var id: String { optionsKey }
    }

    struct Item: Identifiable, Equatable, Sendable {
        let provider: Provider
        let id: String
        let label: String
        let detail: String?
        /// A device that is offline or has local exec off. Shown only while selected, so it can be unticked.
        var offline = false
        /// The member's own account its provider now refuses, until they sign in to it again.
        var refused = false
        /// One of `explicitOptInPersonalProviders`: it can be ticked, but only by hand.
        var explicitOptIn: Bool {
            provider.selectionKey == "personalCredentialIds" && CredentialCatalog.explicitOptInPersonalProviders.contains(id)
        }
        /// Picked by "Select all", All and the defaults: online, and not left to an explicit choice.
        var selectable: Bool { !offline && !explicitOptIn }
    }

    /// The member's own credentials "All" never covers, as the backend's `EXPLICIT_OPT_IN_PERSONAL_PROVIDERS`.
    /// With All on, the server takes one listed in the selection as chosen by hand, so it must not be added here.
    static let explicitOptInPersonalProviders: Set<String> = ["robinhood"]

    static let providers: [Provider] = [
        .init(optionsKey: "devices", selectionKey: "deviceIds", title: "Computers", logo: "", idKey: "deviceId", labelKeys: ["label"], detailKeys: ["platform"], symbol: "laptopcomputer"),
        .init(optionsKey: "awsRoles", selectionKey: "awsRoleIds", title: "AWS", logo: "logo-aws", idKey: "roleId", labelKeys: ["accountAlias", "accountId"], detailKeys: ["roleArn"]),
        .init(optionsKey: "gcpServiceAccounts", selectionKey: "gcpServiceAccountIds", title: "Google Cloud / Firebase", logo: "logo-gcp", idKey: "serviceAccountId", labelKeys: ["projectId"], detailKeys: ["serviceAccountEmail"]),
        .init(optionsKey: "azureAccounts", selectionKey: "azureAccountIds", title: "Azure", logo: "logo-azure", idKey: "accountId", labelKeys: ["label"], detailKeys: ["subscriptionId"]),
        .init(optionsKey: "linodeAccounts", selectionKey: "linodeAccountIds", title: "Linode", logo: "logo-linode", idKey: "accountId", labelKeys: ["label"], detailKeys: []),
        .init(optionsKey: "hetznerAccounts", selectionKey: "hetznerAccountIds", title: "Hetzner", logo: "logo-hetzner", idKey: "accountId", labelKeys: ["label"], detailKeys: []),
        .init(optionsKey: "tencentAccounts", selectionKey: "tencentAccountIds", title: "Tencent Cloud", logo: "logo-tencent", idKey: "accountId", labelKeys: ["label"], detailKeys: ["roleArn"]),
        .init(optionsKey: "aliyunAccounts", selectionKey: "aliyunAccountIds", title: "Alibaba Cloud", logo: "logo-aliyun", idKey: "accountId", labelKeys: ["label"], detailKeys: ["roleArn"]),
        .init(optionsKey: "volcengineAccounts", selectionKey: "volcengineAccountIds", title: "Volcengine", logo: "logo-volcengine", idKey: "accountId", labelKeys: ["label"], detailKeys: ["roleTrn"]),
        .init(optionsKey: "huaweiAccounts", selectionKey: "huaweiAccountIds", title: "Huawei Cloud", logo: "logo-huawei", idKey: "accountId", labelKeys: ["label"], detailKeys: ["domainId"]),
        .init(optionsKey: "zeaburProviders", selectionKey: "zeaburIds", title: "Zeabur", logo: "logo-zeabur", idKey: "zeaburId", labelKeys: ["name"], detailKeys: ["kind"]),
        .init(optionsKey: "onpremClusters", selectionKey: "onpremClusterIds", title: "Clusters", logo: "logo-kubernetes", idKey: "clusterId", labelKeys: ["label"], detailKeys: ["contextName"]),
        .init(optionsKey: "tailscaleClients", selectionKey: "tailscaleClientIds", title: "Tailscale", logo: "logo-tailscale", idKey: "clientId", labelKeys: ["label"], detailKeys: ["oauthClientId"]),
        .init(optionsKey: "betterStackIntegrations", selectionKey: "betterStackIntegrationIds", title: "Better Stack", logo: "logo-betterstack", idKey: "integrationId", labelKeys: ["label"], detailKeys: []),
        .init(optionsKey: "uptimeKumaInstances", selectionKey: "uptimeKumaInstanceIds", title: "Uptime Kuma", logo: "logo-uptime-kuma", idKey: "instanceId", labelKeys: ["label"], detailKeys: ["baseUrl"]),
        .init(optionsKey: "sentryAccounts", selectionKey: "sentryAccountIds", title: "Sentry", logo: "logo-sentry", idKey: "accountId", labelKeys: ["label"], detailKeys: ["userEmail"]),
        .init(optionsKey: "posthogIntegrations", selectionKey: "posthogIntegrationIds", title: "PostHog", logo: "logo-posthog", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["apiBaseUrl"]),
        .init(optionsKey: "linearWorkspaces", selectionKey: "linearWorkspaceIds", title: "Linear", logo: "logo-linear", idKey: "workspaceId", labelKeys: ["label", "workspaceName"], detailKeys: ["workspaceName"]),
        .init(optionsKey: "jiraSites", selectionKey: "jiraSiteIds", title: "Jira", logo: "logo-jira", idKey: "siteId", labelKeys: ["label"], detailKeys: ["siteUrl"]),
        .init(optionsKey: "trelloIntegrations", selectionKey: "trelloIntegrationIds", title: "Trello", logo: "logo-trello", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["username"]),
        .init(optionsKey: "figmaIntegrations", selectionKey: "figmaIntegrationIds", title: "Figma", logo: "logo-figma", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["handle"]),
        .init(optionsKey: "supabaseIntegrations", selectionKey: "supabaseIntegrationIds", title: "Supabase", logo: "logo-supabase", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["handle"]),
        .init(optionsKey: "vercelIntegrations", selectionKey: "vercelIntegrationIds", title: "Vercel", logo: "logo-vercel", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["handle"]),
        .init(optionsKey: "canvaIntegrations", selectionKey: "canvaIntegrationIds", title: "Canva", logo: "logo-canva", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["handle"]),
        .init(optionsKey: "asanaAccounts", selectionKey: "asanaAccountIds", title: "Asana", logo: "logo-asana", idKey: "accountId", labelKeys: ["label"], detailKeys: ["accountEmail"]),
        .init(optionsKey: "plaudAccounts", selectionKey: "plaudAccountIds", title: "Plaud", logo: "logo-plaud", idKey: "bindingId", labelKeys: ["label"], detailKeys: []),
        .init(optionsKey: "vantaIntegrations", selectionKey: "vantaIntegrationIds", title: "Vanta", logo: "logo-vanta", idKey: "integrationId", labelKeys: ["label"], detailKeys: []),
        .init(optionsKey: "secureframeIntegrations", selectionKey: "secureframeIntegrationIds", title: "Secureframe", logo: "logo-secureframe", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["region"]),
        .init(optionsKey: "resendIntegrations", selectionKey: "resendIntegrationIds", title: "Resend", logo: "logo-resend", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["permission"]),
        // The member's own GitHub / Linear, where the team has no binding of it; its id is the provider.
        .init(optionsKey: "personalCredentials", selectionKey: "personalCredentialIds", title: "Personal Credentials", logo: "logo-github", idKey: "provider", labelKeys: ["login"], detailKeys: ["provider"]),
        .init(optionsKey: "githubInstallations", selectionKey: "githubInstallationIds", title: "GitHub", logo: "logo-github", idKey: "installationId", labelKeys: ["accountLogin"], detailKeys: ["accountType"]),
        .init(optionsKey: "gitlabBindings", selectionKey: "gitlabBindingIds", title: "GitLab", logo: "logo-gitlab", idKey: "bindingId", labelKeys: ["username"], detailKeys: ["hostUrl"]),
        .init(optionsKey: "grafanaInstances", selectionKey: "grafanaInstanceIds", title: "Grafana", logo: "logo-grafana", idKey: "instanceId", labelKeys: ["name"], detailKeys: ["grafanaUrl"]),
        .init(optionsKey: "sonarqubeIntegrations", selectionKey: "sonarqubeIntegrationIds", title: "SonarQube", logo: "logo-sonarqube", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["baseUrl"]),
        .init(optionsKey: "notionIntegrations", selectionKey: "notionIntegrationIds", title: "Notion", logo: "logo-notion", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["workspaceName"]),
        .init(optionsKey: "upstashAccounts", selectionKey: "upstashAccountIds", title: "Upstash", logo: "logo-upstash", idKey: "accountId", labelKeys: ["label"], detailKeys: ["email"]),
        .init(optionsKey: "cloudflareAccounts", selectionKey: "cloudflareAccountIds", title: "Cloudflare", logo: "logo-cloudflare", idKey: "accountId", labelKeys: ["accountName"], detailKeys: ["accountId"]),
        // Monid from the team's included budget, then the team's own keys kept in the Vault.
        .init(optionsKey: "managedConnectors", selectionKey: "managedConnectorIds", title: "Monid", logo: "logo-monid", idKey: "id", labelKeys: ["label"], detailKeys: []),
        .init(optionsKey: "monidIntegrations", selectionKey: "monidIntegrationIds", title: "Monid", logo: "logo-monid", idKey: "integrationId", labelKeys: ["label"], detailKeys: ["vaultItemName"]),
    ]

    /// Providers that have at least one credential, in table order.
    let sections: [(provider: Provider, items: [Item])]

    var isEmpty: Bool { sections.isEmpty }
    var allItems: [Item] { sections.flatMap(\.items) }

    /// The member's own providers with an account that still works.
    var connectedPersonal: Set<String> {
        Set(allItems.filter { $0.provider.selectionKey == "personalCredentialIds" && !$0.refused }.map(\.id))
    }

    init(json: JSONValue) {
        sections = Self.providers.compactMap { provider in
            let rows = json[provider.optionsKey]?.arrayValue ?? []
            let items = rows.compactMap { row -> Item? in
                guard let id = row[provider.idKey]?.stringValue else { return nil }
                let label = provider.labelKeys.lazy.compactMap { row[$0]?.stringValue }.first(where: { !$0.isEmpty }) ?? id
                let detail = provider.detailKeys.lazy.compactMap { row[$0]?.stringValue }.first(where: { !$0.isEmpty && $0 != label })
                switch provider.optionsKey {
                case "devices": break
                case "managedConnectors": return Item(provider: provider, id: id, label: label, detail: Self.includedUsage(row))
                case "monidIntegrations": return Item(provider: provider, id: id, label: label, detail: detail.map { String(localized: "Vault · \($0)") })
                default: return Item(provider: provider, id: id, label: label, detail: detail, refused: row["status"]?.stringValue == "reconnect_required")
                }
                let platform = detail.map(Self.platformName)
                let offline = row["available"]?.boolValue == false
                return Item(provider: provider, id: id, label: label, detail: offline ? [platform, "Unavailable"].compactMap { $0 }.joined(separator: " · ") : platform, offline: offline)
            }
            return items.isEmpty ? nil : (provider, items)
        }
    }

    private init(sections: [(provider: Provider, items: [Item])]) {
        self.sections = sections
    }

    func scoped(to scope: CredentialScope) -> CredentialCatalog {
        CredentialCatalog(sections: sections.filter { scope.includes($0.provider.selectionKey) })
    }

    /// The backend's `CONNECTABLE_PROVIDERS`: the selection key an integration question's provider is answered by.
    static let connectKeys: [String: String] = [
        "github": "githubInstallationIds", "gitlab": "gitlabBindingIds", "linear": "linearWorkspaceIds",
        "jira": "jiraSiteIds", "asana": "asanaAccountIds", "sentry": "sentryAccountIds",
        "posthog": "posthogIntegrationIds", "plaud": "plaudAccountIds", "grafana": "grafanaInstanceIds",
        "sonarqube": "sonarqubeIntegrationIds", "notion": "notionIntegrationIds", "upstash": "upstashAccountIds",
        "resend": "resendIntegrationIds", "trello": "trelloIntegrationIds", "figma": "figmaIntegrationIds", "supabase": "supabaseIntegrationIds", "vercel": "vercelIntegrationIds", "canva": "canvaIntegrationIds", "cloudflare": "cloudflareAccountIds",
        "betterstack": "betterStackIntegrationIds", "uptime-kuma": "uptimeKumaInstanceIds",
        "tailscale": "tailscaleClientIds", "zeabur": "zeaburIds", "vanta": "vantaIntegrationIds",
        "secureframe": "secureframeIntegrationIds", "aws": "awsRoleIds", "gcp": "gcpServiceAccountIds",
        "azure": "azureAccountIds", "linode": "linodeAccountIds", "hetzner": "hetznerAccountIds",
        "tencent": "tencentAccountIds", "aliyun": "aliyunAccountIds", "volcengine": "volcengineAccountIds",
        "huawei": "huaweiAccountIds", "onprem-k8s": "onpremClusterIds", "monid": "managedConnectorIds",
    ]

    /// Only what answers a question asking for `providers`, as the server decides: a credential of
    /// that kind, or the member's own one of that name. The team's own Monid key answers for Monid
    /// as the included one does. Nil keeps everything.
    func answering(_ providers: [String]?) -> CredentialCatalog {
        guard let providers else { return self }
        var keys = Set(providers.compactMap { Self.connectKeys[$0] })
        if keys.contains("managedConnectorIds") { keys.insert("monidIntegrationIds") }
        return CredentialCatalog(sections: sections.compactMap { section in
            let items = section.items.filter {
                keys.contains($0.provider.selectionKey)
                    || ($0.provider.selectionKey == "personalCredentialIds" && providers.contains($0.id))
            }
            return items.isEmpty ? nil : (section.provider, items)
        })
    }

    /// What a connector included with the plan has used this month, as the desktop's `managedPickerSublabel`.
    private static func includedUsage(_ row: JSONValue) -> String? {
        if row["status"]?.stringValue == "exhausted" { return String(localized: "Included · Limit reached") }
        guard let spent = row["spentUsd"]?.numberValue, let included = row["includedUsd"]?.numberValue else { return nil }
        let dollars = FloatingPointFormatStyle<Double>.Currency(code: "USD").rounded(rule: .toNearestOrAwayFromZero)
        return String(localized: "Included · \(max(0, spent).formatted(dollars)) / \(max(0, included).formatted(dollars))")
    }

    static func platformName(_ platform: String) -> String {
        switch platform {
        case "darwin": "macOS"
        case "win32": "Windows"
        case "linux": "Linux"
        default: platform
        }
    }

    static func == (a: CredentialCatalog, b: CredentialCatalog) -> Bool {
        a.sections.map(\.items) == b.sections.map(\.items)
    }
}

/// Which credentials a conversation may use, keyed by selection key.
struct CredentialSelection: Equatable, Sendable {
    var ids: [String: Set<String>] = [:]
    /// Stored keys this build has no row for, sent back untouched so a
    /// selection made on a newer client survives an edit here.
    var unknown: [String: JSONValue]?
    /// The kinds a stored selection had, an explicit empty one included; nil for one never stored.
    /// A stored selection sends only these and the kinds changed here: for several kinds a missing
    /// key means "all", which an empty list would revoke.
    var stored: Set<String>?
    /// All: every credential (or computer) the owner can use when the server reads the
    /// selection, ones added later included, as the desktop's `allCredentials` / `allDevices`.
    /// Narrowing a scope here turns its All off; adding to it keeps All.
    var allCredentials = false
    var allDevices = false

    var isEmpty: Bool { ids.values.allSatisfy(\.isEmpty) }
    /// Nothing to send: no selection or All here and no keys only a newer client understands.
    var isBlank: Bool { isEmpty && !allCredentials && !allDevices && (unknown ?? [:]).isEmpty }
    var count: Int { ids.values.reduce(0) { $0 + $1.count } }

    func count(in scope: CredentialScope) -> Int {
        let devices = ids["deviceIds"]?.count ?? 0
        return scope == .devices ? devices : count - devices
    }

    func contains(_ item: CredentialCatalog.Item) -> Bool {
        ids[item.provider.selectionKey]?.contains(item.id) ?? false
    }

    mutating func toggle(_ item: CredentialCatalog.Item) {
        var set = ids[item.provider.selectionKey] ?? []
        if set.contains(item.id) {
            set.remove(item.id)
            if item.provider.selectionKey == "deviceIds" { allDevices = false } else { allCredentials = false }
        } else {
            set.insert(item.id)
        }
        ids[item.provider.selectionKey] = set
    }

    /// Clears only the requested scope (or everything when omitted).
    /// Send explicit empty arrays so the server revokes rather than preserves access.
    mutating func clearAll(scope: CredentialScope? = nil) {
        for provider in CredentialCatalog.providers where scope?.includes(provider.selectionKey) ?? true {
            ids[provider.selectionKey] = []
        }
        if scope != .devices {
            unknown = unknown?.mapValues { $0.arrayValue == nil ? $0 : .array([]) }
            allCredentials = false
        }
        if scope != .credentials { allDevices = false }
    }

    /// Every usable credential, the member's own GitHub / Linear included, as the desktop's Select all.
    mutating func selectAll(in catalog: CredentialCatalog) {
        for item in catalog.allItems where item.selectable && !contains(item) { toggle(item) }
    }

    /// What a conversation starts with when nobody has chosen: All, so ones added later are
    /// included too, with every usable one ticked, Resend, Trello and the member's own Personal
    /// Credentials included. Mirrors the desktop's `defaultCredentialAccess` (#4940).
    mutating func selectDefaults(in catalog: CredentialCatalog) {
        selectAll(in: catalog)
        allCredentials = true
        allDevices = true
    }

    func isAll(in scope: CredentialScope) -> Bool { scope == .devices ? allDevices : allCredentials }

    /// The All switch, as the desktop's `setAll`: every usable row of the scope is ticked either
    /// way, and on also covers ones added later; off leaves the ticks as they are.
    mutating func setAll(_ on: Bool, in catalog: CredentialCatalog, scope: CredentialScope) {
        selectAll(in: catalog)
        if scope == .devices { allDevices = on } else { allCredentials = on }
    }

    func containsAll(in catalog: CredentialCatalog) -> Bool {
        let usable = catalog.allItems.filter(\.selectable)
        return !usable.isEmpty && usable.allSatisfy(contains)
    }

    /// `AgentCredentialSelection` — every known key present, empty arrays allowed.
    var json: JSONValue {
        var o = unknown ?? [:]
        for provider in CredentialCatalog.providers
        where stored.map({ $0.contains(provider.selectionKey) || ids[provider.selectionKey] != nil }) ?? true {
            o[provider.selectionKey] = .array((ids[provider.selectionKey] ?? []).sorted().map(JSONValue.string))
        }
        // Sent only when on: the server reads a missing flag as off, so a narrowed All is stored as the list.
        if allCredentials { o["allCredentials"] = .bool(true) }
        if allDevices { o["allDevices"] = .bool(true) }
        return .object(o)
    }

    private static let metadataKeys: Set<String> = ["updatedAt", "updatedBy"]

    /// From a stored `credentialAccess` object.
    init(json: JSONValue) {
        let known = Set(CredentialCatalog.providers.map(\.selectionKey))
        stored = []
        for (key, value) in json.objectValue ?? [:] {
            if known.contains(key) {
                // null is unset, as the server reads it; anything else is stored, and a value that
                // isn't a list is sent back as an empty one rather than left to mean "all".
                // A null managed connector is none: the server refuses it, so it is not shown ticked.
                if value != .null || key == "managedConnectorIds" { stored?.insert(key) }
                let set = Set(value.arrayValue?.compactMap(\.stringValue) ?? [])
                if !set.isEmpty { ids[key] = set }
            } else if key == "allCredentials" {
                allCredentials = value.boolValue == true
            } else if key == "allDevices" {
                allDevices = value.boolValue == true
            } else if !Self.metadataKeys.contains(key) {
                unknown = (unknown ?? [:]).merging([key: value]) { _, new in new }
            }
        }
    }

    init() {}

    /// The kinds the server reads as every one when a stored selection leaves them unset, as the
    /// desktop's `TEAM_WIDE_WHEN_UNSET`.
    static let teamWideWhenUnset: Set<String> = [
        "githubInstallationIds", "gitlabBindingIds", "grafanaInstanceIds", "sonarqubeIntegrationIds",
        "notionIntegrationIds", "upstashAccountIds", "cloudflareAccountIds", "instaboxAccountIds", "managedConnectorIds",
        "personalCredentialIds",
    ]

    /// What a stored selection reaches: each of those kinds it left unset ticked in full, and every
    /// usable row of a scope whose All is on, so the picker shows what the agent can use and an
    /// edit there stores it as a list (#4034). Neither reaches one that needs an explicit choice.
    func reaching(_ catalog: CredentialCatalog?) -> CredentialSelection {
        guard let catalog else { return self }
        var copy = self
        for item in catalog.allItems where item.selectable {
            let key = item.provider.selectionKey
            let unset = Self.teamWideWhenUnset.contains(key) && !(stored?.contains(key) ?? true)
            let all = isAll(in: key == "deviceIds" ? .devices : .credentials)
            if unset || all { copy.ids[key, default: []].insert(item.id) }
        }
        return copy
    }

    /// Drops ids the catalog no longer offers.
    func pruned(to catalog: CredentialCatalog) -> CredentialSelection {
        var copy = self
        let valid = Dictionary(grouping: catalog.allItems, by: { $0.provider.selectionKey }).mapValues { Set($0.map(\.id)) }
        for key in copy.ids.keys { copy.ids[key] = copy.ids[key]?.intersection(valid[key] ?? []) }
        return copy
    }
}

/// The new-conversation credential state for one team: the catalog, a load
/// error, and the selection. Not persisted: every launch and team switch
/// starts from the defaults, as the desktop does.
struct CredentialDraft {
    private(set) var catalog: CredentialCatalog?
    private(set) var error: String?
    var selection = CredentialSelection()
    /// Bumped by every request and reset; a result for an older one is dropped.
    private var load = 0

    /// The defaults are in place, or failed to load and the picker says so.
    var isReady: Bool { catalog != nil || error != nil }

    /// Starts a request; hand the returned token back to `finish`.
    mutating func begin() -> Int {
        load += 1
        return load
    }

    mutating func finish(_ load: Int, with result: Result<CredentialCatalog, Error>) {
        guard load == self.load else { return }
        switch result {
        case .success(let fresh):
            if catalog == nil { selection.selectDefaults(in: fresh) }
            catalog = fresh
            error = nil
            selection = selection.pruned(to: fresh)
        case .failure(let failure):
            error = failure.localizedDescription
        }
    }

    /// Another team: forget everything and orphan requests still in flight.
    mutating func reset() {
        self = CredentialDraft(load: load + 1)
    }

    private init(load: Int) { self.load = load }
    init() {}
}

/// Auto Mode vs Bypass Permissions — what the first POST of a new
/// conversation sends as `permissionMode`.
enum PermissionMode: String, CaseIterable, Identifiable, Codable {
    case auto, bypass

    var id: String { rawValue }

    var title: String {
        switch self {
        case .auto: String(localized: "Auto Mode")
        case .bypass: String(localized: "Full Access")
        }
    }

    var subtitle: String {
        switch self {
        case .auto: "Risky commands ask for your approval"
        case .bypass: "Run every command without asking (default)"
        }
    }

    var systemImage: String {
        switch self {
        case .auto: "checkmark.shield"
        case .bypass: "shield.slash"
        }
    }
}
