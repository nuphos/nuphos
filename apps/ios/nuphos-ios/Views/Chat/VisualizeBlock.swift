import SwiftUI
#if canImport(UIKit)
import UIKit
import WebKit
#endif

/// Where a visualization's `sendPrompt` / `insertPrompt` go: the composer, never straight to the agent.
private struct VisualizePromptKey: EnvironmentKey { static let defaultValue: ((String) -> Void)? = nil }

extension EnvironmentValues {
    var visualizePrompt: ((String) -> Void)? {
        get { self[VisualizePromptKey.self] }
        set { self[VisualizePromptKey.self] = newValue }
    }
}

#if canImport(UIKit)
/// A finished `nuphos-visualize` page in a sandboxed web view, as tall as its content. If it cannot
/// load or its renderer stops, `fallback` (the code) takes its place.
struct VisualizeBlock<Fallback: View>: View {
    let html: String
    /// A link tapped on the page. Absent, Nuphos pages open in the app and anything else leaves.
    var onLink: ((URL) -> Void)?
    @ViewBuilder let fallback: () -> Fallback

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.visualizePrompt) private var prompt
    @Environment(\.openURL) private var openURL
    @State private var height = 160.0
    @State private var failed = false

    var body: some View {
        if failed {
            fallback()
        } else {
            VisualizeWebView(html: html, dark: colorScheme == .dark, height: $height, failed: $failed,
                             onPrompt: { prompt?($0) }, onOpen: { onLink?($0) ?? open(link: $0) })
                .frame(height: height)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("visualize-block")
        }
    }

    private func open(link url: URL) {
        if !PushNotifications.shared.open(url) { openURL(url) }
    }
}

private struct VisualizeWebView: UIViewRepresentable {
    let html: String
    let dark: Bool
    @Binding var height: Double
    @Binding var failed: Bool
    let onPrompt: (String) -> Void
    let onOpen: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.allowsInlineMediaPlayback = true
        SandboxFrames.install(on: configuration)
        configuration.userContentController.add(WeakHandler(context.coordinator), name: "nuphos")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.bounces = false
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped))
        tap.cancelsTouchesInView = false
        tap.delegate = context.coordinator
        view.addGestureRecognizer(tap)
        context.coordinator.parent = self
        context.coordinator.dark = dark
        view.loadHTMLString(Visualize.document(html, dark: dark), baseURL: nil)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        view.scrollView.isScrollEnabled = height >= Visualize.maxHeight
        if coordinator.dark != dark {
            coordinator.dark = dark
            view.evaluateJavaScript("window.__nuphosTheme(\(Visualize.themeMessage(dark: dark)))")
        }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "nuphos")
    }

    /// A message handler holds its target strongly, so this keeps the web view from keeping the coordinator alive.
    private final class WeakHandler: NSObject, WKScriptMessageHandler {
        weak var target: Coordinator?
        init(_ target: Coordinator) { self.target = target }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            target?.receive(message.body)
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, UIGestureRecognizerDelegate {
        var parent: VisualizeWebView?
        var dark = false
        private var gate = TapGate(now: { Int(ProcessInfo.processInfo.systemUptime * 1000) })

        @objc func tapped() { gate.tap() }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        func receive(_ body: Any) {
            guard let message = body as? [String: Any], let type = message["t"] as? String else { return }
            switch type {
            case "h":
                if let value = (message["v"] as? NSNumber)?.doubleValue { parent?.height = Visualize.clampHeight(value) }
            case "p":
                if let text = Visualize.acceptPrompt(message["v"] as? String), gate.take() { parent?.onPrompt(text) }
            case "o":
                if let url = Visualize.acceptLink(message["v"] as? String), gate.take() { parent?.onOpen(url) }
            default: break
            }
        }

        /// Only the page's own load; every other navigation is dropped, and the page opens links through the bridge.
        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            action.navigationType == .other && action.targetFrame?.isMainFrame == true && action.request.url?.scheme == "about" ? .allow : .cancel
        }

        func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

        func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { parent?.failed = true }
        func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { parent?.failed = true }
        func webViewWebContentProcessDidTerminate(_ view: WKWebView) { parent?.failed = true }
    }
}
#endif
