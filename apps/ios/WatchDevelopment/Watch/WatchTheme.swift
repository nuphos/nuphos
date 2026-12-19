import SwiftUI

// Paper v0.6, dark. Only adapt the text sizes and tap regions for the watch.
enum Ink {
    static let canvas = Color(rgb: 0x141312)
    static let surface = Color(rgb: 0x1A1917)
    static let sunken = Color(rgb: 0x272624)
    static let text = Color(rgb: 0xF2F0EC)
    static let secondary = Color(rgb: 0xB8B4AD)
    static let muted = Color(rgb: 0xA09C95)
    static let running = Color(rgb: 0x5FB57E)
    static let needsYou = Color(rgb: 0xF47A3F)
}

private extension Color {
    init(rgb: Int) {
        self.init(.sRGB, red: Double(rgb >> 16)/255, green: Double((rgb >> 8) & 255)/255,
                  blue: Double(rgb & 255)/255)
    }
}

struct WristProgress: View {
    var body: some View {
        ProgressView().progressViewStyle(.circular)
            .controlSize(.small).tint(Ink.secondary)
    }
}

/// A screen under the system's top bar, as watchOS draws it: the clock sits in the bar, the title
/// and the Back button come from the system, and the content scrolls under the bar instead of
/// under the clock. Nothing here measures the clock, so every case size and text size fits.
struct WristScreen<Content: View>: View {
    let title: String
    var back: (() -> Void)?
    var backDisabled = false
    @ViewBuilder let content: Content

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(Text(verbatim: title))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if let back {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(action: back) { Image(systemName: "chevron.left") }
                                .disabled(backDisabled).accessibilityLabel("Back")
                                .accessibilityIdentifier("wrist-back")
                        }
                    }
                }
                #if os(watchOS)
                .containerBackground(Ink.canvas, for: .navigation)
                #else
                .background(Ink.canvas)
                #endif
        }
    }
}

/// The primary button's colours. A button that is off keeps readable text on a quiet fill, as
/// Apple's guidelines ask, rather than dimming a bright fill until its label disappears.
struct WristPrimary: ViewModifier {
    let enabled: Bool
    var tint: Color = Ink.text
    func body(content: Content) -> some View {
        content
            .foregroundStyle(enabled ? Ink.canvas : Ink.secondary)
            .background(enabled ? tint : Ink.sunken, in: Capsule())
    }
}

struct Press: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .opacity(configuration.isPressed ? 0.82 : 1)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.16), value: configuration.isPressed)
    }
}

/// Where a conversation's bottom bar (Message, Update) sits.
enum ChatBar {
    /// With a choice card pending the bar goes at the end of the scrolling content. A bar pinned
    /// under the card would take about a fifth of a 40 mm screen from the options.
    static func scrolls(withChoices pending: Bool) -> Bool { pending }
}
