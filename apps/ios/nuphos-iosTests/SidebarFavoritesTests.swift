import Foundation
import Testing
@testable import nuphos_ios

enum SidebarFavoritesTests {
    @Test static func run() {
        readsAKeyPin()
        readsADesktopHrefPin()
        ignoresOtherPages()
        print("Sidebar favorites passed")
    }

    private static func entry(key: String? = nil, href: String? = nil) -> SidebarFavorites.Entry {
        SidebarFavorites.Entry(label: "Chat", key: key, href: href)
    }

    private static func readsAKeyPin() {
        #expect(entry(key: "agent-session:ses_abc").sessionId == "ses_abc")
        #expect(entry(key: "agent-session:").sessionId == nil)
    }

    private static func readsADesktopHrefPin() {
        // Desktop pins a chat row by its page path, not by key.
        #expect(entry(href: "/teams/team-1/agent/ses_abc").sessionId == "ses_abc")
        #expect(entry(href: "/teams/team-1/agent/ses_abc?x=1").sessionId == "ses_abc")
        #expect(entry(href: "/teams/team-1/agent/a%20b").sessionId == "a b")
    }

    private static func ignoresOtherPages() {
        #expect(entry(href: "/teams/team-1/agent").sessionId == nil)
        #expect(entry(href: "/teams/team-1/triggers").sessionId == nil)
        #expect(entry(href: "/teams/team-1/agent/ses_abc/extra").sessionId == nil)
        #expect(entry(key: "team.triggers").sessionId == nil)
    }
}
