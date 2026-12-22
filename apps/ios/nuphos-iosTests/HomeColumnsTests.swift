import SwiftUI
import Testing
@testable import nuphos_ios

enum HomeColumnsTests {
    @Test static func run() {
        let columns = NavigationSplitViewVisibility.home(desktopOpen: false)
        #expect(columns.wrappedValue == .all)
        // Compact and back to regular: collapsing writes .detailOnly, which must not stick.
        columns.wrappedValue = .detailOnly
        #expect(columns.wrappedValue == .all)
        // Only an open desktop puts the list away, and closing it brings the list back.
        #expect(NavigationSplitViewVisibility.home(desktopOpen: true).wrappedValue == .detailOnly)
        #expect(NavigationSplitViewVisibility.homeDefault(desktopOpen: false, usesDrawer: false) == .all)
        #expect(NavigationSplitViewVisibility.homeDefault(desktopOpen: false, usesDrawer: true) == .detailOnly)
        #expect(NavigationSplitViewVisibility.homeDefault(desktopOpen: true, usesDrawer: false) == .detailOnly)

        var visibility = NavigationSplitViewVisibility.all
        let stored = Binding(get: { visibility }, set: { visibility = $0 })
        let wide = NavigationSplitViewVisibility.homeSidebar(stored, allowsToggle: true)
        wide.wrappedValue = .detailOnly
        #expect(visibility == .detailOnly)
        wide.wrappedValue = .all
        #expect(visibility == .all)

        let fixed = NavigationSplitViewVisibility.homeSidebar(stored, allowsToggle: false)
        fixed.wrappedValue = .detailOnly
        #expect(visibility == .all)
        let folded = HomeSidebarLayout(isPhone: true, isRegularWidth: false, width: 466)
        let regularPhone = HomeSidebarLayout(isPhone: true, isRegularWidth: false, width: 900)
        let iPad = HomeSidebarLayout(isPhone: false, isRegularWidth: true, width: 768)
        let narrow = HomeSidebarLayout(isPhone: true, isRegularWidth: true, width: 669)
        let wideLayout = HomeSidebarLayout(isPhone: true, isRegularWidth: true, width: 951)
        #expect(folded == .standard && regularPhone == .standard && iPad == .standard)
        #expect(narrow == .drawer && wideLayout == .sideBySide)
        #expect(HomeSidebarLayout(isPhone: true, isRegularWidth: true, width: 799) == .drawer)
        #expect(HomeSidebarLayout(isPhone: true, isRegularWidth: true, width: 800) == .sideBySide)
        #expect(!narrow.usesDrawer(hasConversation: true, desktopOpen: true))
        #expect(!wideLayout.usesDrawer(hasConversation: true, desktopOpen: false))

        // Rotation re-applies the default for the destination while a chat stays open.
        #expect(narrow.initialVisibility(hasConversation: true, desktopOpen: false) == .detailOnly)
        #expect(wideLayout.initialVisibility(hasConversation: true, desktopOpen: false) == .all)
        // A workspace switch applies the same reset with or without a selected chat.
        #expect(narrow.initialVisibility(hasConversation: false, desktopOpen: false) == .all)
        #expect(narrow.initialVisibility(hasConversation: true, desktopOpen: false) == .detailOnly)
        #expect(wideLayout.initialVisibility(hasConversation: true, desktopOpen: true) == .detailOnly)
        print("Home columns passed")
    }
}
