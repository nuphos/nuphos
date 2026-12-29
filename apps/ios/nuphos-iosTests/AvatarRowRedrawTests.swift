import Foundation
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// A list row under a pushed screen, whose picture changes and is loaded by that screen first.
@MainActor
struct AvatarRowRedrawTests {
    @Observable final class Model {
        var url: URL?
        var path: [Int] = []
    }

    struct Face: View {
        let model: Model
        var body: some View {
            CachedAsyncImage(url: model.url, content: { $0.resizable() }, placeholder: { Color(red: 0, green: 1, blue: 0) })
                .frame(width: 100, height: 100)
        }
    }

    struct Screen: View {
        @Bindable var model: Model
        var body: some View {
            NavigationStack(path: $model.path) {
                List { Face(model: model) }
                    .navigationDestination(for: Int.self) { _ in Face(model: model) }
            }
        }
    }

    private func solidPNG(_ color: UIColor) -> URL {
        let data = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).pngData { context in
            color.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }
        return URL(string: "data:image/png;base64,\(data.base64EncodedString())")!
    }

    /// Counts the sampled points of the window that are pure `channel`.
    private func count(_ window: UIWindow, channel: Int) -> Int {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let width = Int(window.bounds.width), height = Int(window.bounds.height)
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        pixels.withUnsafeMutableBytes { buffer in
            let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                    bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.draw(image.cgImage!, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        return stride(from: 0, to: pixels.count, by: 4).count { offset in
            (0..<3).allSatisfy { $0 == channel ? pixels[offset + $0] > 200 : pixels[offset + $0] < 80 }
        }
    }

    private func wait() async { try? await Task.sleep(for: .seconds(2)) }

    @Test func rowShowsAPictureAnotherScreenLoadedFirst() async throws {
        let red = solidPNG(.red), blue = solidPNG(.blue)
        let model = Model()
        model.url = red
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Screen(model: model))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        await wait()

        model.path = [1]
        await wait()
        model.url = blue
        await wait()
        model.path = []
        await wait()
        let shown = (red: count(window, channel: 0), green: count(window, channel: 1), blue: count(window, channel: 2))
        #expect(shown.blue > 1000, "the row shows the new picture, got \(shown)")
    }
}
