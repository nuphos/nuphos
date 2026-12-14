import Foundation

/// The tools the onboarding tour offers and what the first Bot's chat does with each, in one table.
///
/// A tool is connected one of two ways: as the member's own account (Gmail, Google Drive, Google
/// Calendar), a Personal Credential selected by its provider name in `personalCredentialIds`; or as a
/// team connector bound by signing in. The tour shows only the tools the phone can finish connecting
/// (`connectable`), so every pick gets a Connect button in the first chat, then a Try button with
/// the tool's own small read-only task. Adding a tool is one `Tool` entry.
enum OnboardingConnectors {
    enum Kind: Equatable, Sendable {
        /// The member's own account, by its Personal Credential provider.
        case personal
        /// A team connector, by its `Connector.key`.
        case team
    }

    struct Tool: Identifiable, Sendable {
        let key: String
        let title: String
        let logo: String
        /// The tour's group, as the Connectors page categorizes it.
        let group: LocalizedStringResource
        let kind: Kind
        /// What the Bot offers to do once it is connected, for the greeting ("sum up your recent mail").
        let task: String
        let taskZh: String
        /// The Try button's message: a read-only task, sent in the onboarding language.
        let tryPrompt: LocalizedStringResource
        /// The same task, for the Bot's instructions.
        let instruction: String
        var id: String { key }
    }

    /// Every tool the tour can offer, in Desktop's categories and order (connectorCategories.ts, personal first).
    /// Only tools the phone can connect are listed: Slack, Discord, GitLab, Cloudflare and PostHog
    /// join when the phone can finish their sign-in.
    static let tools: [Tool] = [
        Tool(key: "gmail", title: "Gmail", logo: "logo-gmail", group: "Personal", kind: .personal,
             task: "sum up your recent mail", taskZh: "整理最近的信",
             tryPrompt: "Gmail is connected. Please sum up my three most recent emails without sending anything.",
             instruction: "sum up their three most recent emails without sending anything"),
        Tool(key: "google-drive", title: "Google Drive", logo: "logo-google-drive", group: "Personal", kind: .personal,
             task: "find the documents you worked on recently", taskZh: "找出最近編輯過的文件",
             tryPrompt: "Google Drive is connected. Please list up to three files I edited recently without changing anything.",
             instruction: "list up to three files they edited recently without changing anything"),
        Tool(key: "google-calendar", title: "Google Calendar", logo: "logo-google-calendar", group: "Personal", kind: .personal,
             task: "see what’s coming up on your calendar", taskZh: "看看接下來的行程",
             tryPrompt: "Google Calendar is connected. Please list my next three events without changing anything.",
             instruction: "list their next three events without changing anything"),
        Tool(key: "google-sheets", title: "Google Sheets", logo: "logo-google-sheets", group: "Personal", kind: .personal,
             task: "read a spreadsheet you share a link to", taskZh: "讀取你貼上連結的試算表",
             tryPrompt: "Google Sheets is connected. Please ask me for a link to a spreadsheet, then read its title and first rows without changing anything.",
             instruction: "ask them for a link to a spreadsheet, then read its title and first rows without changing anything"),
        Tool(key: "google-docs", title: "Google Docs", logo: "logo-google-docs", group: "Personal", kind: .personal,
             task: "read a document you share a link to", taskZh: "讀取你貼上連結的文件",
             tryPrompt: "Google Docs is connected. Please ask me for a link to a document, then read its title and first paragraph without changing anything.",
             instruction: "ask them for a link to a document, then read its title and first paragraph without changing anything"),
        Tool(key: "google-slides", title: "Google Slides", logo: "logo-google-slides", group: "Personal", kind: .personal,
             task: "read a presentation you share a link to", taskZh: "讀取你貼上連結的簡報",
             tryPrompt: "Google Slides is connected. Please ask me for a link to a presentation, then read its title and slide titles without changing anything.",
             instruction: "ask them for a link to a presentation, then read its title and slide titles without changing anything"),
        Tool(key: "linear", title: "Linear", logo: "logo-linear", group: "Projects & tasks", kind: .team,
             task: "see what’s on your to-do list", taskZh: "看看手上有哪些待辦",
             tryPrompt: "Linear is connected. Please list up to three of my open issues.",
             instruction: "list up to three of their open issues"),
        Tool(key: "jira", title: "Jira", logo: "logo-jira", group: "Projects & tasks", kind: .team,
             task: "see which tickets are assigned to you", taskZh: "看看指派給你的工單",
             tryPrompt: "Jira is connected. Please list up to three tickets assigned to me.",
             instruction: "list up to three tickets assigned to them"),
        Tool(key: "asana", title: "Asana", logo: "logo-asana", group: "Projects & tasks", kind: .team,
             task: "see which tasks are on your plate", taskZh: "看看你手上的任務",
             tryPrompt: "Asana is connected. Please list up to three of my open tasks.",
             instruction: "list up to three of their open tasks"),
        Tool(key: "trello", title: "Trello", logo: "logo-trello", group: "Projects & tasks", kind: .team,
             task: "sum up what’s on your boards", taskZh: "整理看板上的卡片",
             tryPrompt: "Trello is connected. Please sum up up to three cards on my boards.",
             instruction: "sum up up to three cards on their boards"),
        Tool(key: "plaud", title: "Plaud", logo: "logo-plaud", group: "Docs & knowledge", kind: .team,
             task: "sum up your recent recordings", taskZh: "整理最近的錄音",
             tryPrompt: "Plaud is connected. Please sum up my most recent recording.",
             instruction: "sum up their most recent recording"),
        Tool(key: "github", title: "GitHub", logo: "logo-github", group: "Code", kind: .team,
             task: "catch you up on recent pull requests and issues", taskZh: "整理最近的 PR 和 issue",
             tryPrompt: "GitHub is connected. Please list up to three recent pull requests or issues that need my attention.",
             instruction: "list up to three recent pull requests or issues that need their attention"),
        Tool(key: "sentry", title: "Sentry", logo: "logo-sentry", group: "Monitoring", kind: .team,
             task: "see which errors happened recently", taskZh: "看看最近發生了哪些錯誤",
             tryPrompt: "Sentry is connected. Please list up to three recent unresolved errors.",
             instruction: "list up to three recent unresolved errors"),
    ]

    static func tool(_ key: String) -> Tool? { tools.first { $0.key == key } }

    /// Whether the phone can finish connecting `tool` by itself: the member's own account, or a team
    /// connector bound by signing in (OAuth or the GitHub App) whose selection key the server answers.
    static func isConnectable(_ tool: Tool, connectKeys: [String: String]) -> Bool {
        switch tool.kind {
        case .personal:
            return true
        case .team:
            guard connectKeys[tool.key] != nil, let connector = Connector.named(tool.key) else { return false }
            switch connector.bind {
            case .oauth, .githubApp: return true
            case .form, .desktopOnly: return false
            }
        }
    }

    /// The tools the tour offers, grouped in order. Only ones the phone can connect are listed.
    static func tourGroups(connectKeys: [String: String]) -> [(title: LocalizedStringResource, tools: [Tool])] {
        var groups: [(title: LocalizedStringResource, tools: [Tool])] = []
        for tool in tools where isConnectable(tool, connectKeys: connectKeys) {
            if groups.last?.title.key == tool.group.key {
                groups[groups.count - 1].tools.append(tool)
            } else {
                groups.append((tool.group, [tool]))
            }
        }
        return groups
    }

    /// The picked keys the first chat offers a Connect button for, in the table's order.
    static func connectable(_ picks: [String], connectKeys: [String: String]) -> [Tool] {
        tools.filter { picks.contains($0.key) && isConnectable($0, connectKeys: connectKeys) }
    }

    /// Names as a sentence would list them: "A", "A and B", "A, B, and C" (zh-Hant: 「A、B 和 C」).
    static func list(_ names: [String], traditionalChinese zh: Bool) -> String {
        guard names.count > 1, let last = names.last else { return names.first ?? "" }
        let head = names.dropLast()
        if zh { return "\(head.joined(separator: "、")) 和 \(last)" }
        return names.count == 2 ? "\(head[0]) and \(last)" : "\(head.joined(separator: ", ")), and \(last)"
    }

    /// The first message: who the Bot is, that the computer is a trial, then what to do first. Every
    /// picked tool is named with its button; one pick says what the Bot will do with it.
    static func greeting(traditionalChinese zh: Bool, connectors: [Tool]) -> String {
        let introduction = zh
            ? "歡迎！這是 Nuphos 送你的第一台雲端電腦。它附有免費 AI 試用額度，讓你先交給我一件小事，看看 Bot 能怎麼幫你。"
            : "Welcome! This is your first computer from Nuphos, running in the cloud. It comes with free AI trial credit, so you can give me a small task and see what a Bot can do."
        let trial = zh
            ? "這台雲端電腦是暫時給你試用的。等你想繼續使用，我再帶你連接自己的 AI 訂閱或電腦。"
            : "This computer is for a limited trial. When you’re ready to keep going, I can help you connect your own AI subscription or computer."
        return [introduction, trial, invitation(zh: zh, connectors: connectors)].joined(separator: "\n\n")
    }

    private static func invitation(zh: Bool, connectors: [Tool]) -> String {
        guard let first = connectors.first else {
            // No buttons to point at: nothing picked, so ask instead.
            return zh ? "想先試哪件小事？" : "What would you like to try first?"
        }
        let google = connectors.contains { $0.kind == .personal }
        if connectors.count == 1 {
            let title = first.title
            if zh {
                let signIn = google ? "用你自己的 Google 帳號登入，" : ""
                return "你剛才選了 \(title)。點下方的「連接 \(title)」，\(signIn)我就能用試用額度幫你\(first.taskZh)。"
            }
            return google
                ? "You picked \(title). Tap Connect \(title) below, sign in with your own Google account, and I can use your trial credit to \(first.task)."
                : "You picked \(title). Tap Connect \(title) below to try using your trial credit to \(first.task)."
        }
        let names = list(connectors.map(\.title), traditionalChinese: zh)
        let googleNote = google
            ? (zh ? "Google 的工具會用你自己的 Google 帳號登入。" : " Google tools sign in with your own Google account.")
            : ""
        return zh
            ? "你剛才選了 \(names)。點下方任一個「連接」按鈕，就能用試用額度一起跑一個小任務，例如\(first.taskZh)。\(googleNote)"
            : "You picked \(names). Tap any Connect button below and we can try a small task with your trial credit, like having me \(first.task).\(googleNote)"
    }

    /// The onboarding part of the Bot's instructions, after its language and the template's own.
    static func instructions(connectors: [Tool]) -> String {
        let selected = connectors.map { "\($0.title) (\($0.key))" }.joined(separator: ", ")
        var lines = [
            "iOS onboarding:",
            "The user has a temporary free computer with free AI trial credit. Do not quote a dollar amount or push them to connect their own subscription or computer before trying it.",
            "Connector interests: \(selected.isEmpty ? "none selected" : selected).",
            "These are interests only. The iOS onboarding chat offers buttons that start authorization and give this Bot access. If they ask to connect an onboarding connector, point them to its button and wait for confirmation. Never claim access until verified.",
        ]
        if selected.isEmpty {
            lines.append("No connector was selected, so offer a small task first, and mention they can connect tools such as their email, calendar or issue tracker later if they want.")
        } else {
            lines.append("They picked these during onboarding, so open by offering to connect one of them with its button, even when their first message is only a greeting. Keep offering until one is connected or they say no.")
            lines.append("Small read-only first tasks for what they picked: \(connectors.map { "\($0.title): \($0.instruction)" }.joined(separator: "; ")).")
            let google = connectors.filter { $0.kind == .personal }.map(\.title)
            if !google.isEmpty {
                lines.append("\(google.joined(separator: ", ")) use their own Google account (a Personal Credential, not a team connector).")
            }
            lines.append("Once a connector is connected and selected, start with a small read-only task, and never send, delete or change anything in it without their explicit confirmation.")
        }
        lines.append("Bring up their own subscription or computer when they want to continue beyond the trial. Use the Bot’s current name.")
        return lines.joined(separator: "\n")
    }
}
