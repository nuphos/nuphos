#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import SwiftUI

/// The Runtimes page's way to use this iPhone as a computer (preview), shown only in a build with
/// the runtime. Once Nuphos lists this iPhone, these rows sit in its computer's section, above its
/// runtimes, the way a Box's state and Resume do; until then they follow `ThisIPhoneHeader`.
struct ThisIPhoneRows: View {
    private var iphone: ThisIPhone { .shared }

    var body: some View {
        if iphone.active {
            // Like a Box's state row: what it is doing, and the way to stop it.
            HStack(spacing: 12) {
                if iphone.phase == .starting || !iphone.online { ProgressView().controlSize(.small).tint(Theme.muted) }
                VStack(alignment: .leading, spacing: 4) {
                    Text(status).font(.system(size: 13)).foregroundStyle(Theme.muted)
                    notes
                }
                Spacer(minLength: 0)
                Button("Stop") { iphone.stop() }
                    .buttonStyle(.bordered).controlSize(.small)
                    .accessibilityLabel("Stop using this iPhone")
                    .accessibilityIdentifier("this-iphone-stop")
            }
            .listRowInsets(Self.insets)
        } else {
            // Like Open computer desktop and New runtime: an action row in the computer's section.
            Button { iphone.enable() } label: {
                Label {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Use this iPhone").font(.system(size: 15)).foregroundStyle(Theme.heading)
                        notes
                    }
                } icon: { LucideIcon("play").font(.system(size: 15)).foregroundStyle(Theme.heading) }
            }
            .accessibilityIdentifier("this-iphone-enable")
            .listRowInsets(Self.insets)
        }
    }

    @ViewBuilder private var notes: some View {
        Text("Works only while Nuphos is open on this iPhone.").font(.system(size: 13)).foregroundStyle(Theme.muted)
        if let message = iphone.state.message { Text(message).font(.system(size: 13)).foregroundStyle(Theme.attention) }
    }

    static let insets = EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20)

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

/// This iPhone's heading before Nuphos lists it as a computer, in the place of its computer header.
struct ThisIPhoneHeader: View {
    var body: some View {
        HStack(spacing: 12) {
            LucideIcon("smartphone").font(.system(size: 20)).frame(width: 28).foregroundStyle(Theme.body)
            Text("This iPhone").font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.heading)
            PreviewTag()
            Spacer(minLength: 0)
        }
        // One element, read as "This iPhone, Preview", and a heading like a computer's.
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("this-iphone")
    }
}

/// Desktop's stage label: small, uppercase, bordered, quiet.
struct PreviewTag: View {
    var body: some View {
        Text("PREVIEW")
            .font(.system(size: 10, weight: .medium)).kerning(0.6).foregroundStyle(Theme.muted)
            .padding(.horizontal, 4).padding(.vertical, 1)
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.outline, lineWidth: 1))
    }
}
#endif
