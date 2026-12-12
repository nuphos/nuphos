import AVFoundation
import SwiftUI

/// The glyph over a video's frame.
struct PlayGlyph: View {
    var body: some View {
        LucideIcon("play")
            .font(.system(size: 12))
            .foregroundStyle(.white)
            .frame(width: 28, height: 28)
            .background(.black.opacity(0.6), in: Circle())
    }
}

/// A video's first frame, read from the stream without downloading the file.
/// Black until it decodes, or if it can't.
struct VideoFrame: View {
    let url: URL
    @State private var frame: CGImage?

    var body: some View {
        ZStack {
            Color.black
            if let frame { Image(decorative: frame, scale: 1).resizable().scaledToFill() }
        }
        // Its link is renewed before it runs out; a frame already read stays.
        .task(id: url) {
            guard frame == nil else { return }
            let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 252, height: 252)
            frame = try? await generator.image(at: .zero).image
        }
    }
}
