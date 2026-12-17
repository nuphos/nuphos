import SwiftUI
#if canImport(UIKit)
import UIKit
import WebKit
#endif

/// Displays one Team Board inside a sandboxed `WKWebView`, with reload and theme sync (#5413, #7138).
struct TeamBoardDetailView: View {
    let store: TeamBoardsStore
    let boardId: String
    let wide: Bool

    @Environment(\.colorScheme) private var colorScheme
    @State private var board: TeamBoard?
    @State private var items: [TeamBoardItem]?
    @State private var loading = false
    @State private var deleted = false
    @State private var failed = false
    @State private var webFailed = false
    @State private var reloadToken = 0

    private var titleText: String {
        board?.title
            ?? store.boards.first(where: { $0.id == boardId })?.title
            ?? String(localized: "Boards")
    }

    var body: some View {
        Group {
            if deleted {
                unavailableView(message: "This Board was deleted.", canRetry: false)
            } else if let board, !webFailed {
                #if canImport(UIKit)
                TeamBoardWebView(
                    token: store.token,
                    teamId: store.teamId,
                    boardId: boardId,
                    html: board.html,
                    items: items,
                    dark: colorScheme == .dark,
                    reloadToken: reloadToken,
                    failed: $webFailed
                )
                .ignoresSafeArea(.container, edges: .bottom)
                #else
                unavailableView(message: "Could not load this Board.", canRetry: false)
                #endif
            } else if loading && board == nil {
                ProgressView()
                    .tint(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if failed || webFailed {
                unavailableView(message: "Could not load this Board.", canRetry: true)
            } else {
                ProgressView()
                    .tint(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.canvas.ignoresSafeArea())
        .overlay(alignment: .leading) {
            if wide { Theme.separator.frame(width: 0.5).ignoresSafeArea() }
        }
        .navigationTitle(titleText)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await reload(forceWebReload: true) }
                } label: {
                    LucideIcon("rotate-cw", size: 16)
                }
                .disabled(loading)
                .accessibilityLabel("Reload")
                .accessibilityIdentifier("boards.reload")
            }
        }
        .task(id: "\(store.teamId):\(boardId)") {
            await reload(forceWebReload: false)
            await followChanges()
        }
    }

    /// Reads the Board again when the team's changes name it (an agent or a runner wrote it),
    /// and reconnects with backoff.
    private func followChanges() async {
        var failures = 0
        while !Task.isCancelled {
            var request = URLRequest(url: NuphosAPI.baseURL(for: store.token).appending(path: "teams/\(store.teamId)/agent-changes"))
            request.setValue("Bearer \(store.token)", forHTTPHeaderField: "authorization")
            request.setValue("text/event-stream", forHTTPHeaderField: "accept")
            request.setValue("identity", forHTTPHeaderField: "accept-encoding")
            request.setValue(AgentChatAPI.clientVersion, forHTTPHeaderField: "x-atlas-client")
            request.timeoutInterval = 60
            let started = ContinuousClock.now
            do {
                // Three missed 5 s heartbeats is a dead stream.
                for try await event in SSEClient.events(for: request, idleTimeout: .seconds(15))
                where event.event == "board-change" && JSONValue.parse(event.data)?["boardId"]?.stringValue == boardId {
                    await reload(forceWebReload: false)
                }
            } catch SSEClient.Failure.badStatus(404, _) {
                // A backend without the stream: the Reload button still works.
                return
            } catch {}
            failures = ContinuousClock.now - started > .seconds(30) ? 1 : failures + 1
            try? await Task.sleep(for: .milliseconds(min(30_000, 500 << min(failures, 6))))
            // Catch up on what changed while the stream was down.
            if !Task.isCancelled { await reload(forceWebReload: false) }
        }
    }

    private func unavailableView(message: LocalizedStringKey, canRetry: Bool) -> some View {
        VStack(spacing: 14) {
            Text(message)
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("boards.detail.error")
            HStack(spacing: 10) {
                if !wide {
                    Button("All Boards") {
                        store.selectedId = nil
                    }
                    .buttonStyle(.bordered)
                }
                if canRetry {
                    Button("Try again") {
                        Task { await reload(forceWebReload: true) }
                    }
                    .prominentButton()
                    .accessibilityIdentifier("boards.detail.retry")
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func reload(forceWebReload: Bool) async {
        loading = true
        defer { loading = false }

        async let boardResult: Result<TeamBoard, Error> = {
            do { return .success(try await TeamBoardsAPI.get(token: store.token, teamId: store.teamId, boardId: boardId)) }
            catch { return .failure(error) }
        }()
        async let itemsResult: Result<[TeamBoardItem], Error> = {
            do { return .success(try await TeamBoardsAPI.items(token: store.token, teamId: store.teamId, boardId: boardId)) }
            catch { return .failure(error) }
        }()

        switch await boardResult {
        case .success(let loaded):
            board = loaded
            deleted = false
            failed = false
            webFailed = false
            if forceWebReload { reloadToken += 1 }
        case .failure(let error):
            if TeamBoardsAPI.isBoardMissing(error) {
                deleted = true
                board = nil
            } else if TeamBoardsAPI.isAccessDenied(error) || board == nil {
                failed = true
            }
        }

        if case .success(let loadedItems) = await itemsResult {
            items = loadedItems
        }
    }
}

#if canImport(UIKit)
/// Sandboxed `WKWebView` for one Team Board: non-persistent storage, opaque origin, strict CSP,
/// navigation/popup lockdown, and nonce-bound `window.nuphos.board` bridge.
private struct TeamBoardWebView: UIViewRepresentable {
    let token: String
    let teamId: String
    let boardId: String
    let html: String
    let items: [TeamBoardItem]?
    let dark: Bool
    let reloadToken: Int
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(
            host: TeamBoardHost(
                teamId: teamId,
                boardId: boardId,
                client: LiveTeamBoardItemsClient(token: token)
            )
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.allowsInlineMediaPlayback = true
        configuration.dataDetectorTypes = []
        SandboxFrames.install(on: configuration)
        configuration.userContentController.add(WeakHandler(context.coordinator), name: TeamBoardSandbox.messageHandlerName)

        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .automatic
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.accessibilityIdentifier = "boards.webview"

        context.coordinator.parent = self
        context.coordinator.webView = view
        context.coordinator.load(html: html, boardId: boardId, dark: dark, reloadToken: reloadToken, items: items)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        coordinator.webView = view

        if coordinator.loadedHTML != html || coordinator.loadedReloadToken != reloadToken {
            coordinator.load(html: html, boardId: boardId, dark: dark, reloadToken: reloadToken, items: items)
            return
        }

        if coordinator.dark != dark {
            coordinator.dark = dark
            coordinator.deliver(TeamBoardSandbox.themePayload(dark: dark))
        }

        if let items, coordinator.lastItems != items {
            coordinator.lastItems = items
            coordinator.deliver(TeamBoardSandbox.changePayload(items: items))
        }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.cancelPending()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: TeamBoardSandbox.messageHandlerName)
    }

    private final class WeakHandler: NSObject, WKScriptMessageHandler {
        weak var target: Coordinator?
        init(_ target: Coordinator) { self.target = target }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            target?.receive(message)
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: TeamBoardWebView?
        weak var webView: WKWebView?
        let host: TeamBoardHost

        var nonce = ""
        var loadedHTML: String?
        var loadedReloadToken = -1
        var dark = false
        var lastItems: [TeamBoardItem]?
        private var didFinishInitialLoad = false
        private var pendingPayloads: [JSONValue] = []
        private var tasks: [UUID: Task<Void, Never>] = [:]

        init(host: TeamBoardHost) {
            self.host = host
        }

        func load(html: String, boardId: String, dark: Bool, reloadToken: Int, items: [TeamBoardItem]?) {
            cancelPending()
            let nextNonce = UUID().uuidString.lowercased()
            nonce = nextNonce
            loadedHTML = html
            loadedReloadToken = reloadToken
            self.dark = dark
            lastItems = items
            didFinishInitialLoad = false
            pendingPayloads.removeAll()
            let document = TeamBoardSandbox.document(html, boardId: boardId, nonce: nextNonce, dark: dark)
            webView?.loadHTMLString(document, baseURL: nil)
        }

        func cancelPending() {
            tasks.values.forEach { $0.cancel() }
            tasks.removeAll()
            pendingPayloads.removeAll()
        }

        func receive(_ message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame else { return }
            let activeNonce = nonce
            guard let request = TeamBoardSandbox.parseRequest(message.body, expectedNonce: activeNonce) else { return }
            let taskId = UUID()
            let task = Task { [weak self] in
                guard let self else { return }
                defer { self.tasks.removeValue(forKey: taskId) }
                let reply = await self.host.handle(request)
                guard !Task.isCancelled, self.nonce == activeNonce else { return }
                self.deliver(reply)
            }
            tasks[taskId] = task
        }

        func deliver(_ payload: JSONValue) {
            guard didFinishInitialLoad else {
                pendingPayloads.append(payload)
                return
            }
            guard let webView,
                  let script = TeamBoardSandbox.dispatchScript(nonce: nonce, payload: payload) else {
                return
            }
            webView.evaluateJavaScript(script, completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            didFinishInitialLoad = true
            let queued = pendingPayloads
            pendingPayloads.removeAll()
            for payload in queued {
                deliver(payload)
            }
            if let lastItems {
                deliver(TeamBoardSandbox.changePayload(items: lastItems))
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            let kind: TeamBoardSandbox.NavigationKind = switch action.navigationType {
            case .other: .other
            case .linkActivated: .linkActivated
            default: .blocked
            }
            let allowed = TeamBoardSandbox.allowNavigation(
                kind: kind,
                isMainFrame: action.targetFrame?.isMainFrame == true,
                url: action.request.url
            )
            return allowed ? .allow : .cancel
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for action: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            nil
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            guard (error as NSError).code != NSURLErrorCancelled else { return }
            parent?.failed = true
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            guard (error as NSError).code != NSURLErrorCancelled else { return }
            parent?.failed = true
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            parent?.failed = true
        }
    }
}
#endif
