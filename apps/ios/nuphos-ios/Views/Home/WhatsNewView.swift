import SwiftUI
#if canImport(UIKit)
import UIKit
import WebKit
#endif

/// Account › What's New: every changelog article, newest first.
struct WhatsNewView: View {
    private let store: WhatsNew
    /// Articles stay marked for this visit, although showing the list already counts as seeing them.
    @State private var seenBefore: String?
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Half the height of a capital in a title, which grows with the text.
    @ScaledMetric(relativeTo: .body) private var halfCapital: CGFloat = 6

    init(store: WhatsNew? = nil) {
        let store = store ?? .shared
        self.store = store
        _seenBefore = State(initialValue: store.seenSlug)
    }

    var body: some View {
        Group {
            if let entries = store.entries {
                if entries.isEmpty {
                    PageEmptyState(image: "lucide-sparkles", title: "No news yet",
                                   message: "News about Nuphos will show up here.", identifier: "whats-new.empty")
                } else {
                    list(entries)
                }
            } else if store.failed {
                PageEmptyState(image: "lucide-circle-alert", title: "Couldn't load news",
                               message: "Check your connection and try again.", identifier: "whats-new.error") {
                    Button("Try again") { Task { await store.refresh(force: true) } }.prominentButton()
                }
            } else {
                ProgressView().tint(Theme.muted).accessibilityLabel("Loading news")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.canvas)
        .navigationTitle("What's New")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await store.refresh() }
        .onChange(of: store.entries, initial: true) { _, _ in store.markSeen() }
    }

    private func list(_ entries: [ChangelogEntry]) -> some View {
        let newCount = ChangelogFeed.newCount(entries, seen: seenBefore)
        return List {
            Section {
                ForEach(Array(entries.enumerated()), id: \.offset) { index, entry in
                    NavigationLink { ChangelogArticleView(address: entry.url) } label: { row(entry, isNew: index < newCount) }
                        .accessibilityIdentifier("whats-new.row")
                }
            } footer: {
                if store.failed {
                    Text("Couldn't refresh. Showing saved news.").font(.footnote).foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                        .accessibilityIdentifier("whats-new.stale")
                }
            }
            .listRowBackground(Theme.surface)
            .listRowSeparator(.hidden)
        }
        .scrollContentBackground(.hidden)
        .contentMargins(.top, 0, for: .scrollContent)
    }

    private func row(_ entry: ChangelogEntry, isNew: Bool) -> some View {
        // Two lines each, and more once the text is large enough that two hold only a few words.
        let lines = typeSize.isAccessibilitySize ? 6 : 2
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            ListRowMetrics.dot().opacity(isNew ? 1 : 0)
                // Level with the middle of the title's first line at every text size, not standing on its baseline.
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + halfCapital }
                .accessibilityElement().accessibilityLabel(String(localized: "whats-new.new-post", defaultValue: "New post")).accessibilityHidden(!isNew)
            VStack(alignment: .leading, spacing: 3) {
                Text(spoken(entry.title)).font(.body.weight(.semibold)).foregroundStyle(Theme.heading).lineLimit(lines)
                if !entry.summary.isEmpty {
                    Text(spoken(entry.summary)).font(.subheadline).foregroundStyle(Theme.body).lineLimit(lines)
                }
                Text(entry.date, format: Self.day).font(.footnote).foregroundStyle(Theme.muted).padding(.top, 2)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    /// Dates carry no time, so they are read in the zone they were parsed in.
    private static var day: Date.FormatStyle {
        Date.FormatStyle(date: .abbreviated, time: .omitted, locale: HistoryTime.appLanguage, timeZone: .gmt)
    }

    /// Marked with the language of the feed, so VoiceOver set to another one still reads it right.
    private func spoken(_ text: String) -> AttributedString {
        var text = AttributedString(text)
        text.languageIdentifier = store.entriesPrefix.isEmpty ? "en" : store.entriesPrefix
        return text
    }
}

/// One article from the website, without its header and footer.
struct ChangelogArticleView: View {
    /// The article for the browser, in the language the app shows.
    let address: URL
    /// The same article for the app. Nil when the app can't show it.
    private let page: URL?
    @State private var state: LoadState
    @Environment(\.openURL) private var openURL
    @State private var attempt = 0

    enum LoadState { case loading, shown, failed }

    /// A test gives its own `page`, to stay off the network.
    init(address: URL, page: URL? = nil, language: String = AgentChatAPI.appLanguage, state: LoadState = .loading) {
        let prefix = ChangelogFeed.sitePrefix(language: language)
        self.address = ChangelogFeed.articleURL(address, prefix: prefix, embedded: false) ?? address
        self.page = page ?? ChangelogFeed.articleURL(address, prefix: prefix)
        _state = State(initialValue: state)
    }

    var body: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()
            #if canImport(UIKit)
            // Stays while the error shows, so that a slow page still opens when it arrives.
            if let page {
                ArticleWebView(url: page, state: $state, openExternally: { openURL($0) }).id(attempt)
                    .ignoresSafeArea(edges: .bottom)
                    .opacity(state == .failed ? 0 : 1)
                    .accessibilityHidden(state == .failed)
            }
            #endif
            if state == .failed {
                PageEmptyState(image: "lucide-circle-alert", title: "Couldn't load this page",
                               message: "Check your connection and try again.", identifier: "article.error") {
                    VStack(spacing: 8) {
                        Button("Try again") { state = .loading; attempt += 1 }.prominentButton()
                        Button { openURL(address) } label: {
                            // Inside the label, so that all of it takes the tap and not only the words.
                            Text("Open in browser").frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(Theme.link)
                    }
                }
            }
            if state == .loading { ProgressView().tint(Theme.muted).accessibilityLabel("Loading news") }
        }
        .task(id: attempt) {
            // Tells the reader after a while. The page keeps loading.
            try? await Task.sleep(for: .seconds(12))
            if !Task.isCancelled, state == .loading { state = .failed }
        }
        .navigationTitle("")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { openURL(address) } label: { LucideIcon("external-link") }
                    .accessibilityLabel("Open in browser")
            }
        }
    }
}

#if canImport(UIKit)
struct ArticleWebView: UIViewRepresentable {
    let url: URL
    @Binding var state: ChangelogArticleView.LoadState
    let openExternally: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        // The page's own background, so nothing white shows before it loads.
        view.isOpaque = false
        view.backgroundColor = UIColor(Theme.canvas)
        view.scrollView.backgroundColor = UIColor(Theme.canvas)
        view.navigationDelegate = context.coordinator
        view.accessibilityIdentifier = "article.webview"
        #if DEBUG
        if PreviewIsolation.refuses(url) {
            Task { state = .failed }
            return view
        }
        #endif
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) { context.coordinator.parent = self }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.navigationDelegate = nil
        view.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: ArticleWebView
        init(_ parent: ArticleWebView) { self.parent = parent }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            // A link that asks for a new window has no target frame.
            guard action.targetFrame?.isMainFrame != false, let target = action.request.url else { return .allow }
            guard let article = ChangelogFeed.articleURL(target) else {
                parent.openExternally(target)
                return .cancel
            }
            if article == target, action.targetFrame != nil { return .allow }
            webView.load(URLRequest(url: article))
            return .cancel
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            guard response.isForMainFrame, let status = (response.response as? HTTPURLResponse)?.statusCode, status >= 400 else { return .allow }
            parent.state = .failed
            return .cancel
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            parent.state = .shown
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error) }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { parent.state = .failed }

        private func fail(_ error: Error) {
            let error = error as NSError
            // A navigation this delegate cancelled, or one that another replaced.
            if error.domain == NSURLErrorDomain, error.code == NSURLErrorCancelled { return }
            if error.domain == "WebKitErrorDomain", error.code == 102 { return }
            parent.state = .failed
        }
    }
}
#endif

/// The ink dot on Home's account button while What's New has something unseen, which it also keeps up to date.
struct WhatsNewBadge: ViewModifier {
    @Environment(AuthSession.self) private var session
    @Environment(\.scenePhase) private var scenePhase

    private var offered: Bool { WhatsNew.isOffered(token: session.token) }

    func body(content: Content) -> some View {
        let unread = offered && WhatsNew.shared.unread
        content
            // A gap cut out of the avatar keeps the dot apart from initials in the same ink. It is a clip because the
            // toolbar's glass tints a drawn ring and ignores blend modes.
            .clipShape(DotGap(open: unread), style: FillStyle(eoFill: true))
            .overlay(alignment: .topTrailing) {
                if unread { ListRowMetrics.dot().accessibilityHidden(true) }
            }
            .accessibilityValue(unread ? Text("New posts") : Text(verbatim: ""))
            .task(id: offered && scenePhase == .active) {
                if offered, scenePhase == .active { await WhatsNew.shared.refresh() }
            }
    }
}

/// Everything but a circle around the dot in the top trailing corner.
private struct DotGap: Shape {
    let open: Bool

    func path(in rect: CGRect) -> Path {
        var path = Path(rect)
        guard open else { return path }
        let dot = CGRect(x: rect.maxX - ListRowMetrics.dotSize, y: rect.minY, width: ListRowMetrics.dotSize, height: ListRowMetrics.dotSize)
        let gap = Path(ellipseIn: dot.insetBy(dx: -2, dy: -2))
        // Only the part inside: even-odd would draw what sticks out.
        path.addPath(gap.intersection(Path(rect)))
        return path
    }
}
