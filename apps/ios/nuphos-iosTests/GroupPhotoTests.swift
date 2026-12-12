import Foundation
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// A group chat's own photo, as the backend sends it since #5991: base64 WebP on the row and the detail.
enum GroupPhotoTests {
    /// A 2×2 lossless WebP, the shape the backend's 96px render takes.
    static let webp = "UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQooJ3r/+BiOh/AAA="

    private static func row(_ extra: String) -> AgentConversation {
        try! JSONDecoder().decode(AgentConversation.self, from: Data(#"{"sessionId":"c1","title":"Launch plan","kind":"channel"\#(extra)}"#.utf8))
    }

    private static func detail(_ extra: String) -> AgentConversationDetail {
        try! JSONDecoder().decode(AgentConversationDetail.self, from: Data(#"{"title":"Launch plan","kind":"channel","messages":[]\#(extra)}"#.utf8))
    }

    @MainActor @Test static func run() {
        // The list row and the open chat both carry the photo; a chat without one has none.
        #expect(row(#","groupPhoto":"\#(webp)""#).groupPhoto == webp)
        #expect(row("").groupPhoto == nil)
        #expect(detail(#","groupPhoto":"\#(webp)""#).groupPhoto == webp)
        #expect(detail("").groupPhoto == nil)

        // Setting or removing a photo is no post, but an open chat must still read it again.
        #expect(detail(#","groupPhoto":"\#(webp)""#).channelRevision != detail("").channelRevision)

        // Only plain base64 decodes, as Desktop takes it: no data URI, nothing past 64,000 characters.
        #expect(GroupPhoto.data(webp) != nil)
        for bad in [nil, "", "data:image/webp;base64,\(webp)", "not base64!", String(repeating: "A", count: 64_001)] as [String?] {
            #expect(GroupPhoto.data(bad) == nil)
        }

        // The icon draws the photo; no photo, or one that isn't an image, falls back to the faces.
        #expect(ChatIcon.photo(webp)?.size == CGSize(width: 2, height: 2))
        #expect(ChatIcon.photo(nil) == nil)
        #expect(ChatIcon.photo("AAAA") == nil)
        print("Group photo decoding and icon passed")
    }

    /// Long-pressing a group chat's row previews it with the same photo the row shows.
    @MainActor @Test static func preview() {
        func render(_ conversation: AgentConversation) -> Data? {
            let renderer = ImageRenderer(content: BotConversationPreview(conversation: conversation, title: "Launch plan").frame(width: 320))
            renderer.scale = 2
            return renderer.uiImage?.pngData()
        }
        let withPhoto = render(row(#","groupPhoto":"\#(webp)""#))
        #expect(withPhoto != nil)
        #expect(withPhoto != render(row("")))
        print("Group photo preview passed")
    }
}
