import SwiftUI
import Testing
import WebKit
@testable import nuphos_ios

@MainActor
struct LiveThemeTmpTests {
    private func web(in view: UIView) -> WKWebView? {
        if let web = view as? WKWebView { return web }
        return view.subviews.lazy.compactMap { web(in: $0) }.first
    }

    @Test func followsTheme() async throws {
        let folder = try #require(ProcessInfo.processInfo.environment["SHOTS"])
        for _ in 0..<20 where UIApplication.shared.connectedScenes.isEmpty { try await Task.sleep(for: .seconds(1)) }
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        print("LIVETHEME preview mode \(PreviewIsolation.isActive) arguments \(CommandLine.arguments.filter { $0.hasPrefix("-preview") })")
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert
        var page: WKWebView?
        // The first web view of a fresh simulator can start slower than the app's own 12 seconds.
        for attempt in 1...3 where page == nil {
            window.rootViewController = UIHostingController(rootView: NavigationStack {
                ChangelogArticleView(address: URL(string: "https://nuphos.ai/changelog/bot-templates")!)
            })
            window.makeKeyAndVisible()
            for second in 1...16 {
                try await Task.sleep(for: .seconds(1))
                let found = web(in: window)
                let length = try? await found?.evaluateJavaScript("location.href + ' ' + document.readyState + ' ' + document.body.innerText.length") as? String
                print("LIVETHEME attempt \(attempt) second \(second) web \(found != nil) loading \(found?.isLoading ?? false) \(length ?? "-")")
                if let found, let length, length.hasPrefix("https"), length.contains("complete") { page = found; break }
            }
            if page == nil { save(window, "\(folder)/live-failed-\(attempt).png") }
        }
        let shown = try #require(page)
        for (name, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark), ("light-again", .light)] {
            window.overrideUserInterfaceStyle = style
            try await Task.sleep(for: .seconds(3))
            let result = try await shown.evaluateJavaScript("JSON.stringify([matchMedia('(prefers-color-scheme: dark)').matches,location.href,document.body.innerText.length,getComputedStyle(document.body).backgroundColor])")
            print("LIVETHEME \(name) \(result)")
            save(window, "\(folder)/live-\(name).png")
        }
        window.isHidden = true
    }

    private func save(_ window: UIWindow, _ path: String) {
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(filePath: path))
    }
}
