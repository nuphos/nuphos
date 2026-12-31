import Foundation
import Testing
#if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst)
import CarPlay
import UIKit
#endif
@testable import nuphos_ios
struct CarVoiceFlowTests {

    @Test @MainActor func recentsOnlyContainAccessibleConnectedCalls() throws {
        let suite = "car-test-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let history = CarVoiceHistory(defaults: defaults)
        let scope = CarVoiceFlow.Scope(user: "a.b", team: "c", generation: 1, connection: UUID())
        let b = CarVoiceFlow.Target(bot: "b", name: "Old", avatar: nil, background: nil, pinned: false)
        let c = CarVoiceFlow.Target(bot: "c", name: "C", avatar: nil, background: nil, pinned: true)
        let renamed = CarVoiceFlow.Target(bot: "b", name: "New", avatar: nil, background: nil, pinned: false)
        let first = CarVoiceFlow.Attempt(scope: scope, target: b)
        let second = CarVoiceFlow.Attempt(scope: scope, target: c)
        history.record(first, startedAt: nil)
        #expect(history.rows(scope, targets: [b]).isEmpty)
        history.record(first, startedAt: Date(timeIntervalSince1970: 1))
        history.record(second, startedAt: Date(timeIntervalSince1970: 2))
        history.record(first, startedAt: Date(timeIntervalSince1970: 3))
        let again = CarVoiceHistory(defaults: defaults)
        let reconnect = CarVoiceFlow.Scope(user: "a.b", team: "c", generation: 2, connection: UUID())
        let rows = again.rows(reconnect, targets: [c, renamed])
        #expect(rows.map(\.target.name) == ["New", "C"])
        #expect(rows.map(\.connectedAt.timeIntervalSince1970) == [3,2])
        #expect(again.rows(scope, targets: [c]).map(\.target) == [c])
        #expect(again.rows(nil, targets: [b, c]).isEmpty)
        for (user, team) in [("a", "b.c"), ("v","c"), ("a.b","t")] {
            let elsewhere = CarVoiceFlow.Scope(user: user, team: team, generation: 1, connection: UUID())
            #expect(again.rows(elsewhere, targets: [b, c]).isEmpty)
        }
        CarVoiceHistory.clear(in: defaults)
        #expect(history.rows(scope, targets: [b, c]).isEmpty)
    }

    @Test func timeLabels() {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(secondsFromGMT: 0)!
        let today = Date(timeIntervalSince1970: 864000)
        let fmt = DateFormatter()
        fmt.timeZone = utc.timeZone
        fmt.timeStyle = .short
        #expect(CarVoiceHistory.label(today, now: today, calendar: utc) == fmt.string(from: today))
        #expect(CarVoiceHistory.label(today.addingTimeInterval(-1), now: today, calendar: utc) == String(localized: "Yesterday"))
    }

    #if os(iOS) && !targetEnvironment(macCatalyst)
    @Test @MainActor func backgroundMatchesCanvasForEachAppearance() throws {
        guard #available(iOS 27.0, *) else { return }
        let asset = try #require(CarVoiceTemplates.callBackground.imageAsset)
        for (style, expected) in [(UIUserInterfaceStyle.light, [245,244,242]), (.dark, [20,19,18])] {
            let image = asset.image(with: UITraitCollection(userInterfaceStyle: style))
            let cg = try #require(image.cgImage)
            var pixel: [UInt8] = [0, 0, 0, 0]
            let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
            try pixel.withUnsafeMutableBytes { bytes in
                let ctx = try #require(CGContext(data: bytes.baseAddress, width: 1, height: 1,
                    bitsPerComponent: 8, bytesPerRow: 4, space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            }
            #expect(pixel.prefix(3).map { Int($0) } == expected)
        }
    }

    @Test @MainActor func voiceControlsAndStateNames() throws {
        guard #available(iOS 26.4, *) else { return }
        typealias S = CarVoiceTemplates.Status
        #expect(S(phase: nil, muted: false) == .connecting)
        #expect(S(phase: .reconnecting, muted: false) == .connecting)
        #expect(S(phase: .thinking, muted: false) == .thinking)
        #expect(S(phase: .listening, muted: false) == .listening)
        #expect(S(phase: .speaking, muted: false) == .speaking)
        #expect(S(phase: .listening, muted: true) == .muted)
        let icon = try #require(UIImage(systemName: "person.fill"))
        let page = CarVoiceTemplates.panel(name: "A\nB", avatar: icon)
        #expect(page.voiceControlStates.count == 5)
        #expect(page.voiceControlStates.map(\.identifier) == ["connecting", "listening", "thinking", "speaking", "muted"])
        for (state, status) in zip(page.voiceControlStates, S.allCases) {
            #expect(state.titleVariants == ["A B\n" + status.title, status.title])
            if #available(iOS 27.0, *) { #expect(state.backgroundImage != nil) }
        }
        let failed = CarVoiceTemplates.panel(name: "A", avatar: icon, failure: "failure")
        #expect(failed.voiceControlStates.map(\.identifier) == ["failure"])
        #expect(CarVoiceTemplates.microphone(muted: true, action: {}).image != nil)
    }

    @Test @MainActor func realCarPlayTabAndListTemplates() throws {
        guard #available(iOS 26.4, *) else { return }
        let recent = CPListTemplate(title: String(localized: "Recent Calls"), sections: [])
        let bots = CPListTemplate(title: String(localized: "Bots"), sections: [])
        let tabs = CarVoiceTemplates.tabs(recents: recent, bots: bots)
        #expect(tabs.templates.compactMap(\.tabTitle) == [String(localized: "Recent Calls"), String(localized: "Bots")])
        #expect(tabs.templates.allSatisfy { $0.tabImage != nil })
        #expect(CarVoiceDirectory.ready.forRecents(empty: true) == .noHistory)
        #expect(CarVoiceDirectory.loggedOut.forRecents(empty: true) == .loggedOut)
        for state in [CarVoiceDirectory.loading, .loggedOut, .failed("Network"), .noBots, .noHistory, .ready] {
            CarVoiceTemplates.configure(bots, state: state, retry: {})
            #expect(bots.showsSpinnerWhileEmpty == (state == .loading))
            #expect(bots.emptyViewTitleVariants.first == (state == .ready ? nil : state.title))
            #expect(bots.emptyViewSubtitleVariants.first == state.subtitle)
            #expect(bots.trailingNavigationBarButtons.first?.title == (state.retryable ? String(localized: "Retry") : nil))
        }
    }

    @Test @MainActor func grantingMicrophoneClearsHintWithoutDialing() {
        let voice = CarVoiceConnection(startup: CarVoiceBootstrap())
        voice.refreshMicrophone(granted: false)
        #expect(!voice.canUseMicrophone())
        #expect(voice.microphoneHint != nil)
        #expect(voice.message == nil)
        voice.refreshMicrophone(granted: true)
        #expect(voice.microphoneHint == nil)
        #expect(voice.canUseMicrophone())
        #expect(voice.flow.current == nil && voice.call == nil)
    }
    #endif
    @Test func staleSelectionsAndCallTransitions() {
        let phoneID = UUID()
        let a = CarVoiceFlow.Scope(user: "u", team: "t", generation: 1, connection: phoneID)
        let target = CarVoiceFlow.Target(bot: "b", name: "Bee", avatar: nil, background: nil, pinned: true)
        let other = CarVoiceFlow.Target(bot: "d", name: "Dee", avatar: nil, background: nil, pinned: false)
        let blank = CarVoiceFlow.Target(bot: "", name: "unknown", avatar: nil, background: nil, pinned: true)
        let order = CarVoiceFlow.ordered([other, target, blank, other, target])
        #expect(order == [target, other])
        var flow = CarVoiceFlow()
        #expect(flow.begin(scope: a, target: target, choices: [other]) == nil)
        let first = flow.begin(scope: a, target: target, choices: order)!
        #expect(flow.begin(scope: a, target: other, choices: order) == nil)
        #expect(flow.accepts(first, in: a))
        #expect(!flow.accepts(first, in: nil))
        let invalidScopes: [CarVoiceFlow.Scope] = [
            .init(user: "v", team: "t", generation: 1, connection: phoneID),
            .init(user: "u", team: "other", generation: 1, connection: phoneID),
            .init(user: "u", team: "t", generation: 2, connection: phoneID),
            .init(user: "u", team: "t", generation: 1, connection: UUID())
        ]
        for changed in invalidScopes {
            #expect(changed != a)
            let accepted = flow.accepts(first, in: changed)
            #expect(accepted == false)
        }
        for event in [CarVoiceFlow.Event.phoneBackground, .carBackground, .phoneBackground] {
            let endOnBackground = flow.handle(event, connected: true)
            #expect(!endOnBackground)
            #expect(flow.current == first)
        }
        let ended = flow.handle(.disconnect, connected: true)
        #expect(ended)
        let ignored = flow.handle(.disconnect, connected: true)
        #expect(!ignored)
        #expect(flow.current == nil)
        let second = flow.begin(scope: a, target: target, choices: order)!
        #expect(!flow.accepts(first, in: a))
        #expect(flow.accepts(second, in: a))
        let cancelled = flow.handle(.carBackground, connected: false)
        #expect(cancelled)
        #expect(!flow.accepts(second, in: a))
        for e in [CarVoiceFlow.Event.accountChanged, .hangUp, .disconnect] {
            let next = flow.begin(scope: a, target: other, choices: order)!
            let stopped = flow.handle(e, connected: true)
            #expect(stopped)
            #expect(!flow.accepts(next, in: a))
        }
        func can(_ team: String = "t", _ bot: String? = "b", _ fresh: Bool = true,
                 _ readOnly: Bool = false, _ offline: Bool = false) -> Bool {
            CarVoiceFlow.callable(attempt: first, team: team, bot: bot, refreshed: fresh,
                                  readOnly: readOnly, offline: offline)
        }
        #expect(can())
        #expect(!can("other"))
        #expect(!can("t", "different"))
        #expect(!can("t", nil))
        #expect(!can("t", "b", false))
        #expect(!can("t", "b", true, true))
        #expect(!can("t", "b", true, false, true))
    }
}
