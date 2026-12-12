import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// The server's selection keys for the team connectors, as `CredentialCatalog.connectKeys`.
private let connectKeys = [
    "github": "githubInstallationIds", "gitlab": "gitlabBindingIds", "linear": "linearWorkspaceIds",
    "jira": "jiraSiteIds", "asana": "asanaAccountIds", "sentry": "sentryAccountIds",
    "posthog": "posthogIntegrationIds", "plaud": "plaudAccountIds", "trello": "trelloIntegrationIds",
    "cloudflare": "cloudflareAccountIds",
]

private func picked(_ keys: [String]) -> [OnboardingConnectors.Tool] {
    OnboardingConnectors.connectable(keys, connectKeys: connectKeys)
}

@main
enum OnboardingConnectorsTests {
    static func main() {
        let unconnectable = ["slack", "discord", "gitlab", "cloudflare", "posthog"]

        // The tour only offers what the phone can connect, derived from the table.
        let tour = OnboardingConnectors.tourGroups(connectKeys: connectKeys).flatMap(\.tools).map(\.key)
        check(tour == ["gmail", "google-drive", "google-calendar", "google-sheets", "google-docs", "google-slides", "linear", "jira", "asana", "trello", "plaud", "github", "sentry"],
              "the tour lists connectable tools in order, got \(tour)")
        let groups = OnboardingConnectors.tourGroups(connectKeys: connectKeys).map(\.title.key)
        check(groups.count == Set(groups).count, "each group appears once, got \(groups)")
        check(!groups.contains("Communication") && !groups.contains("Cloud"), "groups with nothing connectable are dropped")

        // Every row can be connected and tried; tools without a phone sign-in are not in the table.
        for tool in OnboardingConnectors.tools {
            check(OnboardingConnectors.isConnectable(tool, connectKeys: connectKeys), "\(tool.key) is connectable")
            check(!unconnectable.contains(tool.key), "\(tool.key) has no phone sign-in")
            check(!tool.tryPrompt.key.isEmpty && !tool.task.isEmpty && !tool.taskZh.isEmpty && !tool.instruction.isEmpty,
                  "\(tool.key) has a try prompt, task and instruction")
        }

        // Picks keep the table's order and drop stale picks of tools the tour no longer offers.
        let mixed = picked(["linear", "slack", "gmail", "cloudflare", "google-drive", "unknown"])
        check(mixed.map(\.key) == ["gmail", "google-drive", "linear"], "picks keep the table's order, got \(mixed.map(\.key))")

        // Lists read naturally.
        check(OnboardingConnectors.list(["A"], traditionalChinese: false) == "A", "one name")
        check(OnboardingConnectors.list(["A", "B"], traditionalChinese: false) == "A and B", "two names")
        check(OnboardingConnectors.list(["A", "B", "C"], traditionalChinese: false) == "A, B, and C", "three names")
        check(OnboardingConnectors.list(["A", "B"], traditionalChinese: true) == "A 和 B", "two zh names")
        check(OnboardingConnectors.list(["A", "B", "C"], traditionalChinese: true) == "A、B 和 C", "three zh names")

        // Nothing picked: the generic greeting, which asks instead of pointing at buttons.
        let none = OnboardingConnectors.greeting(traditionalChinese: false, connectors: [])
        check(none.hasSuffix("What would you like to try first?"), "nothing picked asks what to try first:\n\(none)")
        check(!none.contains("Connect"), "nothing picked points at no button")
        check(OnboardingConnectors.greeting(traditionalChinese: true, connectors: []).hasSuffix("想先試哪件小事？"), "zh nothing picked")

        // One pick, personal or team: named with its button and its own task.
        for key in ["gmail", "google-drive", "google-calendar", "google-sheets", "google-docs", "google-slides", "linear", "github", "sentry", "plaud"] {
            let tool = picked([key])
            check(tool.count == 1, "\(key) is connectable")
            let title = tool[0].title
            let text = OnboardingConnectors.greeting(traditionalChinese: false, connectors: tool)
            check(text.contains("You picked \(title). Tap Connect \(title) below"), "\(key) points to its button:\n\(text)")
            check(text.contains(tool[0].task), "\(key) says what the Bot will do:\n\(text)")
            check(text.contains("own Google account") == (tool[0].kind == .personal), "\(key) mentions Google only when it is Google")
            let zh = OnboardingConnectors.greeting(traditionalChinese: true, connectors: tool)
            check(zh.contains("你剛才選了 \(title)。點下方的「連接 \(title)」") && zh.contains(tool[0].taskZh), "\(key) zh:\n\(zh)")
        }
        check(OnboardingConnectors.greeting(traditionalChinese: false, connectors: picked(["linear"]))
            .hasSuffix("You picked Linear. Tap Connect Linear below to try using your trial credit to see what’s on your to-do list."),
            "Linear keeps its invitation")

        // Several picks: all named, any Connect button, the first one's task as the example.
        let two = OnboardingConnectors.greeting(traditionalChinese: false, connectors: picked(["linear", "gmail"]))
        check(two.contains("You picked Gmail and Linear. Tap any Connect button below"), "two picks:\n\(two)")
        check(two.contains("like having me sum up your recent mail") && two.contains("own Google account"), "two picks' example:\n\(two)")
        let teams = OnboardingConnectors.greeting(traditionalChinese: false, connectors: picked(["github", "sentry", "jira"]))
        check(teams.contains("You picked Jira, GitHub, and Sentry."), "three picks:\n\(teams)")
        check(!teams.contains("Google"), "team picks alone do not mention Google")
        let zhMixed = OnboardingConnectors.greeting(traditionalChinese: true, connectors: picked(["gmail", "google-calendar", "linear"]))
        check(zhMixed.contains("你剛才選了 Gmail、Google Calendar 和 Linear。"), "zh mixed:\n\(zhMixed)")

        // The Bot's instructions follow the same picks.
        let gmailInstructions = OnboardingConnectors.instructions(connectors: picked(["gmail"]))
        check(gmailInstructions.contains("Connector interests: Gmail (gmail)."), "the Bot is told Gmail was picked:\n\(gmailInstructions)")
        check(gmailInstructions.contains("open by offering to connect"), "the Bot offers connecting first")
        check(gmailInstructions.contains("Gmail: sum up their three most recent emails"), "the Bot gets Gmail's first task")
        check(gmailInstructions.contains("own Google account"), "the Bot is told Gmail is the member's own account")
        check(!gmailInstructions.contains("Linear"), "the Bot is not steered to Linear when Linear was not picked")
        let mixedInstructions = OnboardingConnectors.instructions(connectors: mixed)
        check(mixedInstructions.contains("Linear: list up to three") && mixedInstructions.contains("Google Drive: list up to three"),
              "every pick gets its own first task:\n\(mixedInstructions)")
        let noneInstructions = OnboardingConnectors.instructions(connectors: [])
        check(noneInstructions.contains("Connector interests: none selected."), "nothing picked says none selected")
        check(noneInstructions.contains("offer a small task first"), "nothing picked offers a small task")
        check(!noneInstructions.contains("open by offering") && !noneInstructions.contains("Google account"),
              "nothing picked adds no connector guidance")

        // Every Try prompt is localized in the string catalog.
        let catalogPath = CommandLine.arguments.dropFirst().first ?? "Shared/Localizable.xcstrings"
        if let data = FileManager.default.contents(atPath: catalogPath),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let strings = json["strings"] as? [String: Any] {
            for tool in OnboardingConnectors.tools {
                let entry = (strings[tool.tryPrompt.key] as? [String: Any])?["localizations"] as? [String: Any] ?? [:]
                for locale in ["zh-Hant", "zh-Hans", "ja", "ko", "th", "id", "es", "fr"] {
                    check(entry[locale] != nil, "\(tool.key)'s try prompt has \(locale)")
                }
            }
        } else {
            check(false, "the string catalog is readable at \(catalogPath)")
        }

        print("OnboardingConnectorsTests: ok")
    }
}
