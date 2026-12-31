import Foundation
import Testing
@testable import nuphos_ios

enum AppLinkTests {
    @Test static func run() {
        let team = "69e989027ab63e8d6a0ffcb6"
        let child = "6797aa32-c875-42d7-8530-1c635060bae5"
        func route(_ link: String) -> AppLink? { AppLink(URL(string: link)!) }
        func handoff(_ page: String) -> String {
            var components = URLComponents(string: "nuphos://open")!
            components.queryItems = [.init(name: "url", value: page), .init(name: "path", value: URL(string: page)?.path())]
            return components.url!.absoluteString
        }

        let session = "https://nuphos.ai/teams/\(team)/agent/\(child)"
        let plan = "https://nuphos.ai/teams/\(team)/plans/42"

        // A tapped nuphos.ai link and the page nuphos.ai hands over through
        // "Open in Nuphos" land on the same screen.
        for link in [session, handoff(session)] {
            #expect(route(link) == .session(teamId: team, sessionId: child), Comment(rawValue: link))
        }
        for link in [plan, handoff(plan)] {
            #expect(route(link) == .plan(PlanLink.Target(teamId: team, planId: "42")), Comment(rawValue: link))
        }
        #expect(route("/teams/\(team)/agent/\(child)") == .session(teamId: team, sessionId: child))
        let board = "https://nuphos.ai/teams/\(team)/boards/69e989027ab63e8d6a0ffcb7"
        for link in [board, handoff(board), "/teams/\(team)/boards/69e989027ab63e8d6a0ffcb7"] {
            #expect(route(link) == .board(.init(teamId: team, boardId: "69e989027ab63e8d6a0ffcb7")), Comment(rawValue: link))
        }
        #expect(route("https://nuphos.ai/teams/\(team)/boards") == nil)
        #expect(route("https://evil.com/teams/\(team)/boards/1") == nil)
        // The Live Activity's own link outside its rows opens the conversation list.
        #expect(route(SessionLink.conversations.absoluteString) == .conversations)

        // Pages without an app screen keep the app where it is.
        for page in [
            "https://nuphos.ai/teams/\(team)/devices/6654656b-87b7-c9a0-7f3a-5d7817b8b06e",
            "https://nuphos.ai/teams/\(team)/agent/memories",
            "https://nuphos.ai/teams/\(team)/infra/aws/793407052998",
            "https://nuphos.ai/",
        ] {
            #expect(route(page) == nil, Comment(rawValue: page))
            #expect(route(handoff(page)) == nil, Comment(rawValue: handoff(page)))
        }

        // The hand-off carries no more trust than the page inside it.
        for link in [
            handoff("https://evil.com/teams/\(team)/agent/\(child)"),
            handoff("https://dev.nuphos.ai/teams/\(team)/agent/\(child)"),
            handoff("http://nuphos.ai/teams/\(team)/agent/\(child)"),
            handoff(handoff(session)),
            "nuphos://open?path=/teams/\(team)/agent/\(child)",
            "nuphos://agent-chat?url=\(session)",
            "nuphos://open",
        ] {
            #expect(route(link) == nil, Comment(rawValue: link))
        }
        print("App link passed")
    }

    private static let team = "https://nuphos.ai/teams/507f1f77bcf86cd799439011"

    /// What nuphos.ai sends for a page: `path` carries its query and fragment too.
    private static func handoff(_ page: String) -> URL {
        var link = URLComponents(string: "nuphos://open")!
        link.queryItems = [.init(name: "url", value: page),
                           .init(name: "path", value: page.replacing("https://nuphos.ai", with: ""))]
        return link.url!
    }

    @Test(arguments: ["designs/board-1", "designs/board-1?page=2#frame", "settings/billing", "home", "new", "devices/box-1", "infra/aws/123456789012",
                      "agent/memories", "agent/skills?tab=team#list"])
    static func aTeamPageWithoutAScreenNeedsAComputer(page: String) {
        #expect(AppLink.needsComputer(URL(string: "\(team)/\(page)")!))
        #expect(AppLink.needsComputer(handoff("\(team)/\(page)")))
    }

    @Test(arguments: [
        "\(team)/agent/task-1", "\(team)/agent/task-1?message=1", "\(team)/agent/task-1#latest", "\(team)/agent",
        "\(team)/agent/memories-1", "\(team)/agent/memories/1", "\(team)/agent/archived", "\(team)/agent/archived/",
        "\(team)/chats", "\(team)/chats/chat-1", "\(team)/plans", "\(team)/plans/42", "\(team)/plans/42?tab=notes",
        "\(team)/boards", "\(team)/boards/board-1", "\(team)/boards/board-1?view=1#item", "\(team)/inbox", "\(team)/triggers",
        "\(team)/schedule", "\(team)/connectors", "\(team)/settings", "\(team)/settings/", "\(team)/settings/integrations",
        "\(team)/settings/members", "\(team)/agents", "\(team)/desktop/box-1",
        team, "https://nuphos.ai/", "https://nuphos.ai/privacy", "https://nuphos.ai/terms", "https://nuphos.ai/agent",
        "https://nuphos.ai/teams/other/designs/board-1", "http://nuphos.ai/teams/507f1f77bcf86cd799439011/designs/board-1",
        "https://docs.nuphos.ai/teams/507f1f77bcf86cd799439011/designs/board-1",
        "https://nuphos.ai.evil.example/teams/507f1f77bcf86cd799439011/designs/board-1",
        "https://example.com/docs", "mailto:hi@example.com",
    ])
    static func aLinkThatOpensSomewhereDoesNot(link: String) {
        #expect(!AppLink.needsComputer(URL(string: link)!))
        #expect(!AppLink.needsComputer(handoff(link)))
    }

    @Test static func computersAndTheirScreensOpenInTheApp() {
        #expect(AppLink(URL(string: "\(team)/agents")!) == .computers(.init(teamId: "507f1f77bcf86cd799439011")))
        #expect(AppLink(URL(string: "\(team)/desktop/box-1")!) == .computers(.init(teamId: "507f1f77bcf86cd799439011", deviceId: "box-1")))
        #expect(AppLink(URL(string: "\(team)/desktop")!) == nil)
    }
}
