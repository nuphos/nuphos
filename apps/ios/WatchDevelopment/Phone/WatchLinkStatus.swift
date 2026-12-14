import SwiftUI

/// The state of the iPhone's link to the watch, with what to do next. It uses
/// only system styles so the panel check can render it on its own.
struct WatchLinkStatus: View {
    let link: WatchLink
    var recheck: () -> Void
    /// Nil when the Watch app cannot be opened from here, which hides the button.
    var openWatchApp: (() -> Void)?

    var body: some View {
        Label {
            Text(title).foregroundStyle(link == .ready ? Color.secondary : Color.primary)
        } icon: {
            Image(systemName: icon).foregroundStyle(link == .ready ? Color.green : Color.orange)
        }
        .accessibilityIdentifier("watch.link." + name)
        if let hint {
            Text(hint).font(.footnote).foregroundStyle(.secondary)
                .accessibilityIdentifier("watch.linkHint")
        }
        if link == .notPaired || link == .notInstalled, let openWatchApp {
            Button("Open Watch app", action: openWatchApp).accessibilityIdentifier("watch.openWatchApp")
        }
        if link != .ready, link != .unsupported {
            Button("Check again", action: recheck).accessibilityIdentifier("watch.recheck")
        }
    }

    private var name: String {
        switch link {
        case .unsupported: "unsupported"
        case .checking: "checking"
        case .notPaired: "notPaired"
        case .notInstalled: "notInstalled"
        case .unreachable: "unreachable"
        case .ready: "ready"
        }
    }

    private var icon: String {
        switch link {
        case .unsupported: "iphone.slash"
        case .checking: "arrow.triangle.2.circlepath"
        case .notPaired: "applewatch.slash"
        case .notInstalled: "arrow.down.app"
        case .unreachable: "applewatch.radiowaves.left.and.right"
        case .ready: "applewatch"
        }
    }

    private var title: LocalizedStringKey {
        switch link {
        case .unsupported: "Apple Watch isn’t available on this device"
        case .checking: "Checking Apple Watch…"
        case .notPaired: "No Apple Watch paired"
        case .notInstalled: "Nuphos isn’t on your watch yet"
        case .unreachable: "Watch not reachable"
        case .ready: "Watch connected"
        }
    }

    private var hint: LocalizedStringKey? {
        switch link {
        case .unsupported: "Use an iPhone paired with an Apple Watch to sync with it."
        case .checking, .ready: nil
        case .notPaired: "Pair your Apple Watch with this iPhone in the Watch app first."
        case .notInstalled: "Open the Watch app on your iPhone. Under My Watch, scroll to Available Apps and tap Install next to Nuphos."
        case .unreachable: "Raise your wrist and open Nuphos on your watch."
        }
    }
}
