import Foundation
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// What made the Bots and Tasks lists hitch, and the picture that stayed after a new URL (#6513).
@MainActor
enum ListHitchRegressionTests {
    @Test static func run() async {
        readingAChatsPostsIsCheap()
        await anAvatarFollowsItsURL()
    }

    /// A catch-up reads every post of a chat on the main actor. With a formatter made for each post's
    /// time it took about 1 ms a post, which is a dropped frame for every few posts. 2,000 posts must
    /// take well under a frame each: the budget below is 50 ms in all, and the cached parser needs a few.
    private static func readingAChatsPostsIsCheap() {
        let messages = (0..<2_000).map { index -> ChatMessage in
            var message = ChatMessage(
                id: "m\(index)", role: .user,
                parts: [ChatPart(json: .object(["type": .string("text"), "text": .string("post \(index)")]))], createdAt: nil)
            message.metadata = .object([
                "version": .number(1),
                "sender": .object(["type": .string("user"), "id": .string("u1"), "displayName": .string("Ana")]),
                "sentAt": .string("2026-12-10T04:\(String(format: "%02d", index / 60 % 60)):\(String(format: "%02d", index % 60)).651Z"),
            ])
            return message
        }
        // The best of three reads, so a busy simulator does not count as a slow parser.
        var posts: [ChannelPost] = []
        let elapsed = (0..<3).map { _ in ContinuousClock().measure { posts = messages.compactMap(ChannelPost.init) } }.min()!
        #expect(posts.count == 2_000)
        #expect(elapsed < .milliseconds(50), "2,000 posts took \(elapsed)")
    }

    private static func solidPNG(_ color: UIColor) -> URL {
        let data = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).pngData { context in
            color.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }
        return URL(string: "data:image/png;base64,\(data.base64EncodedString())")!
    }

    @Observable final class Model {
        var url: URL?
        init(_ url: URL?) { self.url = url }
    }

    struct Probe: View {
        let model: Model
        var body: some View {
            CachedAsyncImage(url: model.url, content: { $0.resizable() }, placeholder: { Color(red: 0, green: 1, blue: 0) })
                .frame(width: 20, height: 20)
        }
    }

    private static func centerPixel(of image: UIImage?) -> [UInt8] {
        guard let cg = image?.cgImage else { return [0, 0, 0, 0] }
        var pixel = [UInt8](repeating: 0, count: 4)
        let space = CGColorSpaceCreateDeviceRGB()
        pixel.withUnsafeMutableBytes { buffer in
            let context = CGContext(data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                    space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            let w = CGFloat(cg.width), h = CGFloat(cg.height)
            context.draw(cg, in: CGRect(x: -w / 2, y: -h / 2, width: w, height: h))
        }
        return pixel
    }

    private static func settle(_ renderer: ImageRenderer<Probe>, until isShown: ([UInt8]) -> Bool) async -> [UInt8] {
        var pixel = centerPixel(of: renderer.uiImage)
        for _ in 0..<40 where !isShown(pixel) {
            try? await Task.sleep(for: .milliseconds(50))
            pixel = centerPixel(of: renderer.uiImage)
        }
        return pixel
    }

    /// An avatar whose URL changes shows the new picture, also when that picture was already cached.
    private static func anAvatarFollowsItsURL() async {
        let red = solidPNG(.red), blue = solidPNG(.blue)
        _ = await AvatarImageCache.shared.load(blue)
        let model = Model(red)
        let renderer = ImageRenderer(content: Probe(model: model))
        renderer.scale = 1
        let first = await settle(renderer) { $0[0] > 200 && $0[2] < 50 }
        #expect(first[0] > 200 && first[2] < 50, "the first URL shows red, got \(first)")
        model.url = blue
        let second = await settle(renderer) { $0[2] > 200 && $0[0] < 50 }
        #expect(second[2] > 200 && second[0] < 50, "the new URL shows blue, got \(second)")
        model.url = nil
        let none = await settle(renderer) { $0[1] > 200 && $0[0] < 50 }
        #expect(none[1] > 200 && none[0] < 50, "no URL shows the placeholder, got \(none)")
    }
}
