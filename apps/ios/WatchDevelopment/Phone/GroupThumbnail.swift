import CryptoKit
import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Pictures for the watch. The watch never fetches anything: the phone shrinks a group's
/// photo, or a member's uploaded picture, to a small JPEG and sends it on request.
/// Bot avatars stay bundled.
enum GroupThumbnail {
    static let side: CGFloat = 96

    static func make(from photo: String?) -> Data? {
        guard let raw = GroupPhoto.data(photo) else { return nil }
        return shrink(raw, side: side, limit: 8000)
    }

    /// A member's uploaded picture, smaller than the group photo.
    static func face(from raw: Data) -> Data? { shrink(raw, side: 64, limit: 4500) }

    private static func shrink(_ raw: Data, side: CGFloat, limit: Int) -> Data? {
        #if canImport(UIKit)
        guard let image = UIImage(data: raw) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let size = CGSize(width: side, height: side)
        let out = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            let ratio = max(side / image.size.width, side / image.size.height)
            let w = image.size.width * ratio, h = image.size.height * ratio
            image.draw(in: CGRect(x: (side - w) / 2, y: (side - h) / 2, width: w, height: h))
        }
        for quality in [0.7, 0.5, 0.35] {
            if let jpeg = out.jpegData(compressionQuality: quality), jpeg.count <= limit { return jpeg }
        }
        return nil
        #else
        return nil
        #endif
    }

    static func tag(_ data: Data) -> String {
        SHA256.hash(data: data).prefix(6).map { String(format: "%02x", $0) }.joined()
    }
}
