import Foundation

/// A nuphos.ai page the app shows itself. Links tapped in a chat and links
/// that open the app both go through here, so the two agree on what opens
/// in-app and what leaves for Safari.
enum AppLink: Equatable {
    case session(teamId: String, sessionId: String)
    case plan(PlanLink.Target)
    case board(BoardTarget)
    case conversations
    case computers(ComputersTarget)

    /// Computers & runtimes of one team, or one computer's screen there.
    struct ComputersTarget: Equatable {
        let teamId: String
        var deviceId: String? = nil
    }

    struct BoardTarget: Equatable {
        let teamId: String
        let boardId: String
    }

    /// The page `url` points at: a nuphos.ai URL, a bare path, or the
    /// `nuphos://open?url=<page>` hand-off nuphos.ai uses to open the app.
    /// Nil for pages the app has no screen for.
    init?(_ url: URL) {
        let page = Self.unwrapped(url)
        if let link = SessionLink.target(in: page) {
            self = .session(teamId: link.teamId, sessionId: link.sessionId)
        } else if let plan = PlanLink.target(in: page) {
            self = .plan(plan)
        } else if let board = Self.board(in: page) {
            self = .board(board)
        } else if let computers = Self.computers(in: page) {
            self = .computers(computers)
        } else if page == SessionLink.conversations {
            self = .conversations
        } else {
            return nil
        }
    }

    /// `/teams/<teamId>/boards/<boardId>`, one Board of one team.
    private static func board(in url: URL) -> BoardTarget? {
        guard let parts = SessionLink.appPath(of: url), parts.count == 4, parts[0] == "teams", parts[2] == "boards",
              parts[1].wholeMatch(of: #/[0-9a-fA-F]{24}/#) != nil,
              parts[3].wholeMatch(of: #/[A-Za-z0-9_-]+/#) != nil else { return nil }
        return BoardTarget(teamId: parts[1], boardId: parts[3])
    }

    /// `/teams/<teamId>/agents` and `/teams/<teamId>/desktop/<deviceId>`.
    private static func computers(in url: URL) -> ComputersTarget? {
        guard let parts = SessionLink.appPath(of: url), parts.count > 2, parts[0] == "teams",
              parts[1].wholeMatch(of: #/[0-9a-fA-F]{24}/#) != nil else { return nil }
        if parts.count == 3, parts[2] == "agents" { return ComputersTarget(teamId: parts[1]) }
        guard parts.count == 4, parts[2] == "desktop", parts[3].wholeMatch(of: #/[A-Za-z0-9_-]+/#) != nil else { return nil }
        return ComputersTarget(teamId: parts[1], deviceId: parts[3])
    }

    /// Whether `url` is a Nuphos Cloud team page the app has no screen for, such
    /// as a design. Safari can't show it either: nuphos.ai hands it straight back
    /// to the app. A link in a section with a screen here is not one of these,
    /// even when a tap can't open that screen yet, apart from the agent pages
    /// that aren't sessions. The sections are the ones in Desktop's `appRoutes.ts`.
    static func needsComputer(_ url: URL) -> Bool {
        guard let parts = SessionLink.appPath(of: unwrapped(url)), parts.count > 2, parts[0] == "teams",
              parts[1].wholeMatch(of: #/[0-9a-fA-F]{24}/#) != nil else { return false }
        // Archived opens from the Agent page; the other pages beside the sessions have no screen.
        if parts[2] == "agent" {
            return parts.count == 4 && parts[3] != "archived" && SessionLink.agentPages.contains(parts[3])
        }
        if parts[2] == "settings" { return parts.count > 3 && !settingsWithScreens.contains(parts[3]) }
        return !sectionsWithScreens.contains(parts[2])
    }

    /// `agents` is Runtimes, and `triggers` and `schedule` are older addresses of the Inbox.
    private static let sectionsWithScreens: Set = [
        "agents", "boards", "chats", "connectors", "desktop", "inbox", "plans", "schedule", "triggers",
    ]
    /// `integrations`, and Settings with no page, are older addresses of Connectors.
    private static let settingsWithScreens: Set = ["integrations", "members"]

    /// The page inside a `nuphos://open` link; any other URL as it is. The
    /// page still has to pass the exact-origin checks of the targets above.
    private static func unwrapped(_ url: URL) -> URL {
        guard url.scheme == "nuphos", url.host() == "open",
              let page = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "url" })?.value
                .flatMap(URL.init(string:)),
              page.scheme != "nuphos" else { return url }
        return page
    }
}
