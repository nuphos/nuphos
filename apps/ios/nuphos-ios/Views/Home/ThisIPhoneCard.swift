#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import SwiftUI

/// The Runtimes page's way to use this iPhone as a computer (preview), shown only in a build with
/// the runtime. Once on, this iPhone is listed with the other computers, and its Codex signs in
/// from there like any runtime.
struct ThisIPhoneCard: View {
    private var iphone: ThisIPhone { .shared }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            LucideIcon("smartphone").font(.system(size: 20)).frame(width: 28).foregroundStyle(Theme.body)
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("This iPhone").font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.heading)
                    PreviewTag()
                }
                Text(status).font(.system(size: 12)).foregroundStyle(Theme.muted)
                Text("Works only while Nuphos is open on this iPhone.").font(.system(size: 12)).foregroundStyle(Theme.muted)
                HStack(spacing: 10) {
                    if iphone.active {
                        Button("Stop") { iphone.stop() }.buttonStyle(.bordered).accessibilityIdentifier("this-iphone-stop")
                    } else {
                        Button("Use this iPhone") { iphone.enable() }.buttonStyle(.borderedProminent).accessibilityIdentifier("this-iphone-enable")
                    }
                    if iphone.phase == .starting { ProgressView().controlSize(.small).tint(Theme.muted) }
                }
                .controlSize(.small)
                .padding(.top, 2)
                if let message = iphone.state.message { Text(message).font(.system(size: 12)).foregroundStyle(Theme.attention) }
            }
            Spacer(minLength: 6)
        }
        .accessibilityIdentifier("this-iphone")
    }

    private var status: String {
        switch iphone.phase {
        case .off: String(localized: "Off")
        case .starting: String(localized: "Starting…")
        case .running:
            if !iphone.online { String(localized: "Connecting…") }
            else if iphone.state.codexSignedIn == false { String(localized: "Online · sign in to Codex below") }
            else { String(localized: "Online") }
        }
    }
}

/// Desktop's stage label: small, uppercase, bordered, quiet.
private struct PreviewTag: View {
    var body: some View {
        Text("PREVIEW")
            .font(.system(size: 10, weight: .medium)).kerning(0.6).foregroundStyle(Theme.muted)
            .padding(.horizontal, 4).padding(.vertical, 1)
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.outline, lineWidth: 1))
    }
}
#endif
