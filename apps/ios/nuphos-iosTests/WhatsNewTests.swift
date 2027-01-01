import Foundation
import SwiftUI
import Testing
import WebKit
@testable import nuphos_ios

@MainActor
struct WhatsNewTests {
    private static func item(_ slug: String, title: String? = nil, date: String = "2026-12-20", url: String? = nil) -> [String: Any] {
        ["slug": slug, "title": title ?? "Title \(slug)", "summary": "Summary", "date": date, "url": url ?? "https://nuphos.ai/changelog/\(slug)"]
    }

    private static func feed(_ entries: [Any], version: Any = 1) -> Data {
        try! JSONSerialization.data(withJSONObject: ["version": version, "entries": entries])
    }

    private func defaults() -> UserDefaults { UserDefaults(suiteName: "whats-new-\(UUID())")! }

    @Test func leavesOutBrokenEntries() {
        let entries = ChangelogFeed.parse(Self.feed([
            Self.item("one"), "text", Self.item(" "), Self.item("two", date: "2026-13-40"),
            Self.item("three", url: "https://example.com/changelog/three"), Self.item("four", date: "2026-12-01T08:00:00Z"),
        ]))
        #expect(entries?.map(\.slug) == ["one", "four"])
    }

    @Test func refusesFeedsItCannotRead() {
        #expect(ChangelogFeed.parse(Data("<html>".utf8)) == nil)
        #expect(ChangelogFeed.parse(Self.feed([], version: 2)) == nil)
        #expect(ChangelogFeed.parse(Self.feed([], version: true)) == nil)
        #expect(ChangelogFeed.parse(Self.feed([])) == [])
    }

    @Test func opensOnlyArticlesInTheApp() {
        func opened(_ address: String, _ prefix: String? = nil) -> String? {
            ChangelogFeed.articleURL(URL(string: address)!, prefix: prefix)?.absoluteString
        }
        #expect(opened("https://nuphos.ai/changelog/a", "") == "https://nuphos.ai/changelog/a?embed=1&lang=en")
        #expect(opened("https://nuphos.ai/changelog/a", "zh-TW") == "https://nuphos.ai/zh-TW/changelog/a?embed=1&lang=zh-TW")
        #expect(opened("https://nuphos.ai/ja/changelog/a") == "https://nuphos.ai/ja/changelog/a?embed=1&lang=ja")
        let embedded = "https://nuphos.ai/ja/changelog/a?embed=1&lang=ja"
        #expect(opened(embedded) == embedded)
        #expect(opened("https://nuphos.ai/changelog/a?lang=ko&from=app&lang=th#part", "ja")
            == "https://nuphos.ai/ja/changelog/a?from=app&embed=1&lang=ja#part")
        for outside in ["http://nuphos.ai/changelog/a", "https://nuphos.ai/changelog", "https://nuphos.ai/changelog/../pricing",
                        "https://nuphos.ai/pricing", "https://nuphos.ai.example.com/changelog/a", "https://nuphos.ai:8443/changelog/a",
                        "https://user@nuphos.ai/changelog/a", "https://nuphos.ai/fr/changelog/a", "mailto:hi@nuphos.ai"] {
            #expect(opened(outside) == nil, Comment(rawValue: outside))
        }
    }

    @Test func opensTheBrowserInTheLanguageOfTheApp() {
        func opened(_ address: String, _ language: String) -> String {
            ChangelogArticleView(address: URL(string: address)!, language: language).address.absoluteString
        }
        let article = "https://nuphos.ai/changelog/a"
        #expect(opened(article, "zh-Hant") == "https://nuphos.ai/zh-TW/changelog/a?lang=zh-TW")
        #expect(opened(article, "ja") == "https://nuphos.ai/ja/changelog/a?lang=ja")
        #expect(opened("\(article)?embed=1&from=app#part", "ja") == "https://nuphos.ai/ja/changelog/a?from=app&lang=ja#part")
        for language in ["en", "fr"] { #expect(opened(article, language) == "\(article)?lang=en", Comment(rawValue: language)) }
    }

    @Test func picksTheWebsiteLanguage() {
        let expected = ["en": "", "fr": "", "zh-Hant": "zh-TW", "zh-Hans": "zh-CN", "ja": "ja", "ko": "ko", "th": "th", "id": "id", "es": "es"]
        for (language, prefix) in expected { #expect(ChangelogFeed.sitePrefix(language: language) == prefix, Comment(rawValue: language)) }
    }

    @Test func readsTheFeedInTheWebsiteLanguage() {
        #expect(ChangelogFeed.feedURL(prefix: "").absoluteString == "https://nuphos.ai/changelog/feed.json")
        #expect(ChangelogFeed.feedURL(prefix: "zh-TW").absoluteString == "https://nuphos.ai/zh-TW/changelog/feed.json")
    }

    @Test func countsWhatCameAfterTheLastSeenArticle() {
        let entries = ChangelogFeed.parse(Self.feed(["a", "b", "c"].map { Self.item($0) }))!
        #expect(ChangelogFeed.newCount(entries, seen: "c") == 2)
        #expect(ChangelogFeed.newCount(entries, seen: "a") == 0)
        #expect(ChangelogFeed.newCount(entries, seen: nil) == 1)
        #expect(ChangelogFeed.newCount(entries, seen: "gone") == 1)
        #expect(ChangelogFeed.newCount([], seen: nil) == 0)
    }

    @Test func staysUnreadUntilTheListIsShown() async {
        let defaults = defaults()
        let store = WhatsNew(defaults: defaults, download: { _ in Self.feed([Self.item("b"), Self.item("a")]) })
        #expect(!store.unread)
        await store.refresh()
        #expect(store.unread)
        store.markSeen()
        #expect(!store.unread)
        // Kept for the next launch, before anything is downloaded.
        let relaunched = WhatsNew(defaults: defaults, download: { _ in throw URLError(.notConnectedToInternet) })
        #expect(relaunched.entries?.count == 2 && !relaunched.unread)
    }

    @Test func keepsTheSavedCopyWhenARefreshFails() async {
        var time = Date(timeIntervalSince1970: 1_800_000_000)
        var downloads = 0
        let store = WhatsNew(defaults: defaults(), now: { time }, download: { _ in
            downloads += 1
            if downloads > 1 { throw URLError(.notConnectedToInternet) }
            return Self.feed([Self.item("a")])
        })
        await store.refresh()
        await store.refresh()
        #expect(downloads == 1, "A recent copy is not downloaded again")
        time += WhatsNew.freshness
        await store.refresh()
        #expect(downloads == 2 && store.failed && store.entries?.count == 1)
    }

    @Test func aNewLanguageReadsTheFeedAgainAndKeepsWhatWasSeen() async {
        let defaults = defaults()
        var prefix = ""
        var asked: [String] = []
        func launch() -> WhatsNew {
            WhatsNew(defaults: defaults, sitePrefix: { prefix }) {
                asked.append($0)
                return Self.feed([Self.item("b", title: "Title in \($0)"), Self.item("a")])
            }
        }
        let store = launch()
        await store.refresh()
        store.markSeen()
        prefix = "zh-TW"
        await store.refresh()
        #expect(store.entries?.first?.title == "Title in zh-TW", "A recent copy in another language is not kept")
        #expect(store.entriesPrefix == "zh-TW" && !store.unread)
        let relaunched = launch()
        await relaunched.refresh()
        #expect(asked == ["", "zh-TW"], "A recent copy in the same language is")
        prefix = ""
        await relaunched.refresh()
        #expect(relaunched.entries?.first?.title == "Title in " && !relaunched.unread)
    }

    @Test func aLanguageChosenWhileTheFeedIsReadIsAskedForNext() async {
        var prefix = ""
        var asked: [String] = []
        var answer: CheckedContinuation<Void, Never>?
        let store = WhatsNew(defaults: defaults(), sitePrefix: { prefix }) {
            asked.append($0)
            if $0.isEmpty { await withCheckedContinuation { answer = $0 } }
            return Self.feed([Self.item("a", title: "Title in \($0)")])
        }
        let english = Task { await store.refresh() }
        while answer == nil { await Task.yield() }
        prefix = "ja"
        let japanese = Task { await store.refresh() }
        await Task.yield()
        answer?.resume()
        await english.value
        await japanese.value
        #expect(asked == ["", "ja"] && store.entries?.first?.title == "Title in ja")
    }

    @Test func aCopySavedBeforeLanguagesWereKeptIsEnglish() async {
        let defaults = defaults()
        defaults.set(Self.feed([Self.item("b")]), forKey: "whatsNewFeed")
        defaults.set(Date.now.timeIntervalSince1970, forKey: "whatsNewFetchedAt")
        var asked: [String] = []
        for prefix in ["", "ja"] {
            await WhatsNew(defaults: defaults, sitePrefix: { prefix }) { asked.append($0); return Self.feed([]) }.refresh()
        }
        #expect(asked == ["ja"])
    }

    @Test func aLanguageThatCannotBeReadShowsEnglishAndIsAskedForAgain() async {
        for answer in [nil, Data("<html>".utf8), Self.feed([], version: 2)] {
            var asked: [String] = []
            var broken = true
            let store = WhatsNew(defaults: defaults(), sitePrefix: { "ja" }) {
                asked.append($0)
                if broken, $0 == "ja" { guard let answer else { throw URLError(.notConnectedToInternet) }; return answer }
                return Self.feed([Self.item($0.isEmpty ? "english" : $0)])
            }
            await store.refresh()
            #expect(store.entries?.map(\.slug) == ["english"] && store.entriesPrefix.isEmpty && !store.failed)
            broken = false
            await store.refresh()
            #expect(store.entries?.map(\.slug) == ["ja"] && asked == ["ja", "", "ja"])
        }
    }

    @Test func keepsLoadingASlowArticle() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ChangelogArticleView(address: URL(string: "https://nuphos.ai/changelog/a")!,
                                 page: URL(string: "https://127.0.0.1/changelog/a")!, state: .failed)
                // The page isn't an article, so it would open in Safari.
                .environment(\.openURL, OpenURLAction { _ in .handled })
        })
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func web(in view: UIView) -> WKWebView? { view as? WKWebView ?? view.subviews.lazy.compactMap { web(in: $0) }.first }
        for _ in 0 ..< 50 where web(in: window) == nil { try await Task.sleep(for: .milliseconds(100)) }
        #expect(web(in: window) != nil, "The page still loads while the error shows")
    }

    @Test func showsAnArticleThatArrivesAfterTheError() {
        var state = ChangelogArticleView.LoadState.failed
        let article = ArticleWebView(url: URL(string: "https://nuphos.ai/changelog/a?embed=1")!,
                                     state: Binding(get: { state }, set: { state = $0 }), openExternally: { _ in })
        article.makeCoordinator().webView(WKWebView(), didCommit: nil)
        #expect(state == .shown)
    }
}
