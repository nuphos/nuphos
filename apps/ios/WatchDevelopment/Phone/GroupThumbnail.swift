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
        #if canImport(UIKit)
        guard let raw = GroupPhoto.data(photo), let image = UIImage(data: raw) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let size = CGSize(width: side, height: side)
        let out = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            let ratio = max(side / image.size.width, side / image.size.height)
            let w = image.size.width * ratio, h = image.size.height * ratio
            image.draw(in: CGRect(x: (side - w) / 2, y: (side - h) / 2, width: w, height: h))
        }
        guard let jpeg = out.jpegData(compressionQuality: 0.7), jpeg.count <= 8000 else { return nil }
        return jpeg
        #else
        return nil
        #endif
    }

    static func tag(_ data: Data) -> String {
        SHA256.hash(data: data).prefix(6).map { String(format: "%02x", $0) }.joined()
    }
}
