import SwiftUI

/// A Bot wears its face; a Task (no face) shows its runtime mark (#1691).
struct AgentAvatar: View {
    let agentId: String
    let runtime: String?
    var size: CGFloat = 24
    var showBadge = true
    var avatarBackground: String?
    @Environment(\.layoutDirection) private var layoutDirection
    @AppStorage(BotAvatars.enabledKey, store: BotAvatars.defaults) private var enabled = true

    var body: some View {
        Group {
            if enabled, let face = BotFaces.shared.face(for: agentId) {
                let photoURL = BotAvatars.uploadedURL(face, apiBase: NuphosAPI.baseURL)
                let artworkSize = size / 1.18
                let badgeSize: CGFloat = size <= 24 ? 11 : size < 44 ? 14 : 18
                // A face this build doesn't ship falls back to the one the id derives, as on Desktop.
                Group {
                    if let url = photoURL {
                        AsyncImage(url: url) { phase in
                            if let image = phase.image {
                                image.resizable().scaledToFill()
                                    .frame(width: size, height: size)
                                    .clipShape(Circle())
                            } else {
                                Image(BotAvatars.asset(for: agentId)).resizable().scaledToFit().frame(width: artworkSize, height: artworkSize)
                            }
                        }
                    } else {
                        Image(BotAvatars.asset(named: face) ?? BotAvatars.asset(for: agentId)).resizable().scaledToFit().frame(width: artworkSize, height: artworkSize)
                    }
                }
                    .frame(width: size, height: size)
                    // White unless the Bot picked a tint; never see-through.
                    .background(Circle().fill(Theme.avatarBackground(avatarBackground ?? BotFaces.shared.background(for: agentId))))
                    .overlay(alignment: .bottomTrailing) {
                        if showBadge, runtime != nil {
                            AgentRuntimeBadge(runtime: runtime, size: badgeSize)
                                .offset(x: layoutDirection == .rightToLeft ? -badgeOffset(badgeSize) : badgeOffset(badgeSize),
                                        y: badgeOffset(badgeSize))
                        }
                    }
                    .compositingGroup()
            } else {
                RuntimeMark(runtime: runtime, size: min(size, 20))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private func badgeOffset(_ badgeSize: CGFloat) -> CGFloat {
        badgeSize / 2 - size / 2 + size / sqrt(8)
    }
}

/// Decorative mark shared with the group avatar's topmost badge layer.
struct AgentRuntimeBadge: View {
    let runtime: String?
    let size: CGFloat
    var body: some View {
        RuntimeMark(runtime: runtime, size: max(1, size - 2))
            .padding(1)
            .background(Theme.surface, in: Circle())
            .accessibilityHidden(true)
    }
}
