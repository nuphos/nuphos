#if canImport(UIKit)
import SwiftUI
import UIKit
import WebKit

/// Renders a finished `mermaid` code block inside an offline sandboxed WKWebView,
/// aligned with the code block container. Falls back to `fallback` if rendering fails.
struct MermaidBlock<Fallback: View>: View {
    let source: String
    @ViewBuilder let fallback: () -> Fallback

    @Environment(\.colorScheme) private var scheme
    @State private var height = Mermaid.placeholderHeight
    @State private var ready = false
    @State private var failed = false
    @State private var fullscreen = false
    @State private var copied = false
    @State private var copyTask: Task<Void, Never>?

    var body: some View {
        if failed || Mermaid.bundledScript == nil {
            fallback()
        } else {
            let dark = scheme == .dark
            let shade = dark ? Color.white.opacity(0.1) : Color.black.opacity(0.05)
            VStack(spacing: 0) {
                HStack(spacing: 4) {
                    Text(verbatim: "MERMAID")
                        .font(.footnote.monospaced())
                        .foregroundStyle(Theme.muted)
                    Spacer()
                    Button(action: copySource) {
                        Image(copied ? "lucide-check" : "lucide-copy")
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 14, height: 14)
                            .foregroundStyle(copied ? Color.green : Theme.muted)
                            .frame(width: 32, height: 32)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(copied ? "Copied" : "Copy source"))
                    .accessibilityIdentifier("mermaid-copy")
                    Button { fullscreen = true } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(Theme.muted)
                            .frame(width: 32, height: 32)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("View fullscreen"))
                    .accessibilityIdentifier("mermaid-expand")
                }
                .padding(.leading, 12)
                .padding(.trailing, 4)
                .padding(.vertical, 2)
                .background(shade)

                Button { fullscreen = true } label: {
                    MermaidWebView(
                        source: source,
                        dark: dark,
                        fullscreen: false,
                        height: $height,
                        ready: $ready,
                        failed: $failed
                    )
                    .frame(maxWidth: .infinity)
                    .frame(height: height)
                    .allowsHitTesting(false)
                    .opacity(ready ? 1 : 0)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("View fullscreen"))
                .accessibilityIdentifier("mermaid-preview")
            }
            .background(shade)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("mermaid-block")
            .onDisappear { copyTask?.cancel() }
            #if os(iOS)
            .fullScreenCover(isPresented: $fullscreen) {
                MermaidFullscreenView(source: source)
            }
            #endif
        }
    }

    private func copySource() {
        UIPasteboard.general.string = source
        copyTask?.cancel()
        copied = true
        copyTask = Task {
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { copied = false }
        }
    }
}

#if os(iOS)
private struct MermaidFullscreenView: View {
    let source: String

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var height = Mermaid.maxHeight
    @State private var ready = false
    @State private var failed = false
    @State private var copied = false
    @State private var copyTask: Task<Void, Never>?

    var body: some View {
        let dark = scheme == .dark
        VStack(spacing: 0) {
            HStack {
                Button { dismiss() } label: {
                    Label("Close", image: "lucide-x")
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .accessibilityIdentifier("mermaid-fullscreen-close")
                Spacer()
                Text(verbatim: "MERMAID")
                    .font(.footnote.monospaced())
                    .foregroundStyle(Theme.muted)
                Spacer()
                Button(action: copySource) {
                    Label(copied ? "Copied" : "Copy source", image: copied ? "lucide-check" : "lucide-copy")
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .accessibilityIdentifier("mermaid-fullscreen-copy")
            }
            .labelStyle(.iconOnly)
            .font(.body.weight(.medium))
            .foregroundStyle(Color.primary)
            .padding(.horizontal, 8)
            .padding(.top, 4)

            if failed {
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: source)
                        .font(.footnote.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(16)
                }
            } else {
                MermaidWebView(
                    source: source,
                    dark: dark,
                    fullscreen: true,
                    height: $height,
                    ready: $ready,
                    failed: $failed
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityIdentifier("mermaid-fullscreen-webview")
            }
        }
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .onDisappear { copyTask?.cancel() }
    }

    private func copySource() {
        UIPasteboard.general.string = source
        copyTask?.cancel()
        copied = true
        copyTask = Task {
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { copied = false }
        }
    }
}
#endif

private struct MermaidWebView: UIViewRepresentable {
    let source: String
    let dark: Bool
    let fullscreen: Bool
    @Binding var height: Double
    @Binding var ready: Bool
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        if let script = Mermaid.bundledScript {
            config.userContentController.addUserScript(
                WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
        }
        config.userContentController.add(WeakHandler(context.coordinator), name: "nuphos")

        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.bounces = fullscreen
        view.scrollView.isScrollEnabled = fullscreen
        view.scrollView.showsHorizontalScrollIndicator = false
        view.scrollView.showsVerticalScrollIndicator = false
        if fullscreen {
            view.scrollView.minimumZoomScale = 1.0
            view.scrollView.maximumZoomScale = 4.0
            let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.toggleZoom(_:)))
            doubleTap.numberOfTapsRequired = 2
            doubleTap.delegate = context.coordinator
            view.addGestureRecognizer(doubleTap)
            context.coordinator.webView = view
        }
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        context.coordinator.parent = self
        context.coordinator.dark = dark
        view.loadHTMLString(Mermaid.document(source, dark: dark, fullscreen: fullscreen), baseURL: nil)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if coordinator.dark != dark {
            coordinator.dark = dark
            view.evaluateJavaScript("window.__nuphosMermaidTheme&&window.__nuphosMermaidTheme(\(dark ? "true" : "false"))")
        }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "nuphos")
    }

    private final class WeakHandler: NSObject, WKScriptMessageHandler {
        weak var target: Coordinator?
        init(_ target: Coordinator) { self.target = target }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            target?.receive(message.body)
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, UIGestureRecognizerDelegate {
        var parent: MermaidWebView?
        weak var webView: WKWebView?
        var dark = false

        @objc func toggleZoom(_ recognizer: UITapGestureRecognizer) {
            guard let scroll = webView?.scrollView else { return }
            let target: CGFloat = scroll.zoomScale > 1.05 ? 1.0 : 2.0
            scroll.setZoomScale(target, animated: true)
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            true
        }

        func receive(_ body: Any) {
            guard let msg = body as? [String: Any], let type = msg["t"] as? String else { return }
            switch type {
            case "r":
                if let h = (msg["h"] as? NSNumber)?.doubleValue {
                    parent?.height = Mermaid.clampHeight(h)
                }
                parent?.ready = true
            case "e":
                parent?.failed = true
            default:
                break
            }
        }

        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            action.navigationType == .other && action.targetFrame?.isMainFrame == true && action.request.url?.scheme == "about" ? .allow : .cancel
        }

        func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            nil
        }

        func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { parent?.failed = true }
        func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { parent?.failed = true }
        func webViewWebContentProcessDidTerminate(_ view: WKWebView) { parent?.failed = true }
    }
}
#endif
