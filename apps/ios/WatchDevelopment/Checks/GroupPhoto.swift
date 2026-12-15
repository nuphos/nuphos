import Foundation

/// The checks build the Phone sources without the app. GroupThumbnail reads `GroupPhoto`, which lives in the app's
/// AgentConversation.swift and pulls in the chat models, so this copy stands in for it. Keep it identical to that one.
enum GroupPhoto {
    static func data(_ photo: String?) -> Data? {
        guard let photo, photo.count <= 64_000,
              photo.range(of: "^[A-Za-z0-9+/]+={0,2}$", options: .regularExpression) != nil else { return nil }
        return Data(base64Encoded: photo)
    }
}
