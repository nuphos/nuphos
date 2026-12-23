import SwiftUI

/// Port of the desktop `Avatar`: the picture when there is one, otherwise
/// initials on the violet gradient.
struct AvatarView: View {
    let user: NuphosUser
    var size: CGFloat = 64

    var body: some View {
        Group {
            if let url = user.avatar {
                CachedAsyncImage(url: url, content: { $0.resizable().scaledToFill() }, placeholder: { fallback })
            } else {
                fallback
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay(Circle().strokeBorder(Theme.hairline, lineWidth: 1))
        .accessibilityLabel(user.displayName)
    }

    private var fallback: some View {
        ZStack {
            LinearGradient(
                colors: [Theme.violet500, Theme.violet700],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            Text(user.initials)
                .font(.system(size: size * 0.36, weight: .semibold, design: .rounded))
                // The gradient is body to heading, which flips with the theme, so the
                // initials take the surface colour: light on dark, dark on light.
                .foregroundStyle(Theme.surface)
        }
    }
}

/// `AsyncImage` that keeps what it loaded: returning to the chat list drops no avatar back to
/// its initials, and it serves the pictures a list shows again and again: the
/// first frame of a row that scrolls back in already has its picture (#6513).
struct CachedAsyncImage<Content: View, Placeholder: View>: View {
    let url: URL?
    @ViewBuilder let content: (Image) -> Content
    @ViewBuilder let placeholder: () -> Placeholder

    /// Only wakes the view once a picture has arrived. What shows is always read from the cache
    /// by the current `url`, so a new `url` never keeps the picture of the last one.
    @State private var arrived: URL?

    var body: some View {
        Group {
            if let image = cached {
                content(image)
            } else {
                placeholder()
            }
        }
        .task(id: url) {
            guard let url, AvatarImageCache.shared.image(for: url) == nil else { return }
            if await AvatarImageCache.shared.load(url) != nil { arrived = url }
        }
    }

    private var cached: Image? {
        _ = arrived
        return url.flatMap { AvatarImageCache.shared.image(for: $0) }
    }
}

/// Small in-memory cache. Avatars are few, tiny, and re-shown constantly;
/// `URLCache` alone still costs a decode and a frame of placeholder.
@MainActor
final class AvatarImageCache {
    static let shared = AvatarImageCache()

    private var images: [URL: Image] = [:]
    private var inFlight: [URL: Task<Image?, Never>] = [:]

    func image(for url: URL) -> Image? { images[url] }

    func load(_ url: URL) async -> Image? {
        if let image = images[url] { return image }
        if let task = inFlight[url] { return await task.value }
        let task = Task<Image?, Never> {
            guard let (data, _) = try? await URLSession.shared.data(from: url),
                  let platformImage = UIImage(data: data) else { return nil }
            return Image(uiImage: platformImage)
        }
        inFlight[url] = task
        let image = await task.value
        inFlight[url] = nil
        if let image { images[url] = image }
        return image
    }
}

#Preview {
    HStack(spacing: 16) {
        AvatarView(user: .preview)
        AvatarView(user: .preview, size: 40)
    }
    .padding()
    .background(Theme.canvas)
}
