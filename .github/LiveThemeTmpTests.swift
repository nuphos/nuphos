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
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ChangelogArticleView(address: URL(string: "https://nuphos.ai/changelog/bot-templates")!)
        })
        window.windowLevel = .alert
        window.makeKeyAndVisible()
        try await Task.sleep(for: .seconds(15))
        let page = try #require(web(in: window))
        for (name, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark), ("light-again", .light)] {
            window.overrideUserInterfaceStyle = style
            try await Task.sleep(for: .seconds(2))
            let result = try await page.evaluateJavaScript("JSON.stringify([matchMedia('(prefers-color-scheme: dark)').matches,location.href,document.body.innerText.length,getComputedStyle(document.body).backgroundColor])")
            print("LIVETHEME \(name) \(result)")
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try image.pngData()?.write(to: URL(filePath: "\(folder)/live-ios-\(name).png"))
        }
        window.isHidden = true
    }
}
