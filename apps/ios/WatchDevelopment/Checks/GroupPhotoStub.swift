import Foundation

/// Stand-in for `GroupPhoto` in `nuphos-ios/Models/AgentConversation.swift`, which the app target
/// compiles. The standalone checks do not build the app, so they use this same rule.
enum GroupPhoto {
    static func data(_ photo: String?) -> Data? {
        guard let photo, photo.count <= 64_000,
              photo.range(of: "^[A-Za-z0-9+/]+={0,2}$", options: .regularExpression) != nil else { return nil }
        return Data(base64Encoded: photo)
    }
}
