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
        let folded = HomeSidebarLayout(isPhone: true, isRegularWidth: false, isPortrait: true, hasVerticalBar: false)
        let regularPhone = HomeSidebarLayout(isPhone: true, isRegularWidth: false, isPortrait: true, hasVerticalBar: false)
        let iPad = HomeSidebarLayout(isPhone: false, isRegularWidth: true, isPortrait: true, hasVerticalBar: false)
        let portrait = HomeSidebarLayout(isPhone: true, isRegularWidth: true, isPortrait: true, hasVerticalBar: false)
        let landscape = HomeSidebarLayout(isPhone: true, isRegularWidth: true, isPortrait: false, hasVerticalBar: true)
        #expect(folded == .standard && regularPhone == .standard && iPad == .standard)
        #expect(portrait == .duoPortrait && landscape == .duoLandscape)

        // Rotation re-applies the default for the destination while a chat stays open.
        #expect(portrait.initialVisibility(hasConversation: true, desktopOpen: false) == .detailOnly)
        #expect(landscape.initialVisibility(hasConversation: true, desktopOpen: false) == .all)
        // A workspace switch applies the same reset with or without a selected chat.
        #expect(portrait.initialVisibility(hasConversation: false, desktopOpen: false) == .all)
        #expect(portrait.initialVisibility(hasConversation: true, desktopOpen: false) == .detailOnly)
        #expect(landscape.initialVisibility(hasConversation: true, desktopOpen: true) == .detailOnly)
        print("Home columns passed")
    }
}
