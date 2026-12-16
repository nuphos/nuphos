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

struct ConversationTitle: View {
    let name: String?
    var isGroup = false

    var body: some View {
        HStack(spacing: 3) {
            if isGroup {
                Image(systemName: "person.3.fill").font(.system(size: 11)).accessibilityLabel("Group")
            }
            Text(verbatim: name ?? "Nuphos")
        }
            .font(.system(size: 14, weight: .semibold))
            .lineLimit(1).minimumScaleFactor(0.74)
            .padding(.leading, 10).padding(.trailing, 63)
            .frame(maxWidth: .infinity, minHeight: 35, alignment: .leading)
            .background(Ink.canvas)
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
