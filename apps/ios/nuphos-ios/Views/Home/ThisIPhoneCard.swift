#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import SwiftUI

/// The Runtimes page's way to use this iPhone as a computer (preview), shown only in a build with
/// the runtime. Once Nuphos lists this iPhone, these rows sit in its computer's section, above its
/// runtimes, the way a Box's state and Resume do; until then they follow `ThisIPhoneHeader`.
struct ThisIPhoneRows: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    private var iphone: ThisIPhone { .shared }

    var body: some View {
        if iphone.active {
            // Like a Box's state row: what it is doing, and the way to stop it.
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
                : AnyLayout(HStackLayout(spacing: 12))
            layout {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    if iphone.phase == .starting || !iphone.online {
                        ProgressView().controlSize(.small).tint(Theme.muted)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(status).font(.footnote).foregroundStyle(Theme.muted)
                        notes
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                }
                Button("Stop") { iphone.stop() }
                    .buttonStyle(.bordered).controlSize(.small)
                    .accessibilityLabel("Stop using this iPhone")
                    .accessibilityIdentifier("this-iphone-stop")
            }
            .listRowInsets(Self.insets)
        } else {
            // Like Open computer desktop and New runtime: an action row in the computer's section.
            Button { iphone.enable() } label: {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    LucideIcon("play").font(.subheadline).foregroundStyle(Theme.heading)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Use this iPhone").font(.subheadline).foregroundStyle(Theme.heading)
                        notes
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityIdentifier("this-iphone-enable")
            .listRowInsets(Self.insets)
        }
    }

    @ViewBuilder private var notes: some View {
        Text("Works only while Nuphos is open on this iPhone.").font(.footnote).foregroundStyle(Theme.muted)
        if let message = iphone.state.message { Text(message).font(.footnote).foregroundStyle(Theme.attention) }
    }

    static let insets = EdgeInsets(top: 12, leading: 44, bottom: 12, trailing: 20)

    private var status: String {
        switch iphone.phase {
        case .off: String(localized: "Off")
        case .starting: String(localized: "Starting…")
        case .running:
            if !iphone.online { String(localized: "Connecting…") }
            else if iphone.state.codexSignedIn == false { String(localized: "Online · sign in to Codex in New runtime") }
            else { String(localized: "Online") }
        }
    }
}

/// This iPhone's heading before Nuphos lists it as a computer, in the place of its computer header.
struct ThisIPhoneHeader: View {
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 12) {
            LucideIcon("smartphone").font(.system(size: 20)).frame(width: 28).foregroundStyle(Theme.body)
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Text("This iPhone").font(.callout.weight(.semibold)).foregroundStyle(Theme.heading)
                PreviewTag()
            }
            .fixedSize(horizontal: false, vertical: true)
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
    @ScaledMetric(relativeTo: .caption2) private var fontSize: CGFloat = 10

    var body: some View {
        Text("PREVIEW")
            .font(.system(size: fontSize, weight: .medium)).kerning(0.6).foregroundStyle(Theme.muted)
            .padding(.horizontal, 4).padding(.vertical, 1)
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.outline, lineWidth: 1))
    }
}
#endif
