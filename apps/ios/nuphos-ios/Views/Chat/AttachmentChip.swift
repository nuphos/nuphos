import SwiftUI

#if canImport(UIKit)
import UIKit
typealias AttachmentImage = UIImage
#else
import AppKit
typealias AttachmentImage = NSImage
#endif

extension Image {
    init(attachment image: AttachmentImage) {
        #if canImport(UIKit)
        self.init(uiImage: image)
        #else
        self.init(nsImage: image)
        #endif
    }
}

extension AttachmentRefs {
    /// A sent message's own photos and its uploads.
    init(photos: Int, transfers: [TransferUpload]) {
        self.init(inlineImages: photos, uploads: transfers.map { $0.files.map { ($0.fileName, $0.photo) } })
    }
}

extension AttachmentRefs.Ref {
    var label: String {
        kind == .image ? String(localized: "Image \(number)") : String(localized: "Video \(number)")
    }
}

/// A reference in a message's text: the attachment's thumbnail as its icon, then its number.
struct AttachmentChip: View {
    let ref: AttachmentRefs.Ref
    var thumbnail: AttachmentImage?

    static let height: CGFloat = 22

    var body: some View {
        HStack(spacing: 4) {
            ZStack {
                if let thumbnail {
                    Image(attachment: thumbnail).resizable().scaledToFill()
                } else {
                    Theme.sunken
                    if ref.kind == .image { LucideIcon(systemName: "photo", size: 10).foregroundStyle(Theme.muted) }
                }
                if ref.kind == .video {
                    Image(systemName: "play.fill").font(.system(size: 6)).foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.6), radius: 1)
                }
            }
            .frame(width: 14, height: 14)
            .clipShape(RoundedRectangle(cornerRadius: 3, style: .continuous))
            Text(ref.label).font(Theme.Text.label.weight(.medium)).foregroundStyle(Theme.heading).lineLimit(1)
        }
        .padding(.leading, 4)
        .padding(.trailing, 6)
        .frame(height: Self.height)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        .fixedSize()
    }
}

/// The number a referenced tile shares with its chip.
struct AttachmentNumberBadge: View {
    let number: Int

    var body: some View {
        Text(number, format: .number)
            .font(.system(size: 11, weight: .semibold).monospacedDigit())
            .foregroundStyle(.white)
            .frame(minWidth: 18, minHeight: 18)
            .background(.black.opacity(0.6), in: Capsule())
            .padding(4)
    }
}

/// The square every attachment thumbnail is drawn in: no border, a hairline only on dark.
struct AttachmentTileShape: ViewModifier {
    var badge: Int?
    @Environment(\.colorScheme) private var scheme

    static var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 10, style: .continuous) }

    func body(content: Content) -> some View {
        content
            .clipShape(Self.shape)
            // A wide image fills past its square; clipping hides the rest but
            // still takes taps there, which would open it instead of its neighbour.
            .contentShape(Self.shape)
            .overlay(Self.shape.strokeBorder(scheme == .dark ? Theme.hairline : .clear))
            .overlay(alignment: .topLeading) { if let badge { AttachmentNumberBadge(number: badge) } }
    }
}

/// What a message's referenced attachments need from the card that holds them.
struct AttachmentReferences {
    let refs: AttachmentRefs
    /// Which of the message's uploaded groups this card draws.
    let groups: Range<Int>
    let referenced: Set<AttachmentRefs.Ref>
    /// A tapped chip's reference; the card opens it and clears it.
    var opening: Binding<AttachmentRefs.Ref?> = .constant(nil)
    var onThumbnail: (AttachmentRefs.Ref, AttachmentImage) -> Void = { _, _ in }
}
