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
    var showsDuration = false
    @State private var frame: CGImage?
    @State private var duration: Duration?

    var body: some View {
        // The frame goes over the black so filling it never widens the tile.
        Color.black
            .overlay {
                if let frame { Image(decorative: frame, scale: 1).resizable().scaledToFill() }
            }
            .clipped()
        .overlay(alignment: .bottomTrailing) {
            if let duration {
                Text(duration, format: .time(pattern: .minuteSecond))
                    .font(.system(size: 11, weight: .medium).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 5).padding(.vertical, 1)
                    .background(.black.opacity(0.6), in: Capsule())
                    .padding(4)
            }
        }
        .task(id: url) {
            guard showsDuration, duration == nil,
                  let time = try? await AVURLAsset(url: url).load(.duration), time.seconds.isFinite else { return }
            duration = .seconds(time.seconds.rounded())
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
