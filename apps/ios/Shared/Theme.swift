import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Palette that follows the system appearance. Every color here has a light
/// and a dark value; views never force a color scheme.
enum Theme {
    // Nuphos Design System v0.6, November 2026.
    static let canvas = adaptive(light: 0xF5F4F2, dark: 0x141312)
    static let surface = adaptive(light: 0xFCFBF9, dark: 0x1A1917)
    static let sunken = adaptive(light: 0xEEECE8, dark: 0x272624)
    /// Cards that ask for an action, as the composer: lifted by a ring, not a tint.
    static let raised = adaptive(light: 0xFFFFFE, dark: 0x242321)
    static let heading = adaptive(light: 0x1C1A17, dark: 0xF2F0EC)
    static let body = adaptive(light: 0x5C5852, dark: 0xB8B4AD)
    static let muted = adaptive(light: 0x69645D, dark: 0xA09C95)
    static let link = adaptive(light: 0x2F4F7F, dark: 0x7C9CCB)
    /// A switch's on color. The app tints with `heading`, which is near-white in dark
    /// and blends into the white knob, so switches take the success green instead.
    static let toggleOn = success
    static let success = adaptive(light: 0x2B7346, dark: 0x5FB57E)
    static let attention = adaptive(light: 0xB83A0A, dark: 0xF47A3F)
    /// The Bot widget's card: `sunken`, a step lighter in the dark so it stands off the Home Screen.
    static let widgetCard = adaptive(light: 0xEEECE8, dark: 0x2A2927)
    /// A Bot widget's speech bubble: always a step lighter than the card under it.
    static let widgetBubble = adaptive(light: 0xFFFFFF, dark: 0x383633)
    static let warning = attention
    /// A schedule set aside: amber, apart from what waits on someone (#6602).
    static let paused = adaptive(light: 0xA04606, dark: 0xF5A623)
    static let unread = heading
    static let badge = attention

    // Compatibility names keep existing controls on the shared palette.
    static let chatCanvas = surface
    static let bubble = sunken
    /// The viewer's own message. Light: the brand fill, as the primary
    /// button. Dark: the Bot widget's bubble color (the brand there is
    /// near-white), so the white text keeps 12:1 contrast.
    static let sentBubble = adaptive(light: 0x1C1A17, dark: 0x383633)
    static let onSentBubble = adaptive(light: 0xFCFBF9, dark: 0xFFFFFF)
    static let brand = heading
    static let brandText = link
    static let violet500 = body
    static let violet700 = heading
    static let selected = sunken
    static let control = sunken
    static let faint = muted
    static let outline = heading.opacity(0.12)
    static let hairline = heading.opacity(0.08)
    static let separator = heading.opacity(0.08)
    /// A Bots or Tasks row's preview, and its time and chevron.
    static let preview = heading.opacity(0.52)
    static let stamp = heading.opacity(0.28)

    /// The disc behind a Bot's character; none, unset or a tint this build doesn't know is white.
    static func avatarBackground(_ name: String?) -> Color { Color(hex: BotAvatars.backgroundHex(name)) }

    enum Space {
        static let small: CGFloat = 8
        static let medium: CGFloat = 12
        static let large: CGFloat = 16
        static let page: CGFloat = 20
    }
    enum Radius {
        static let button: CGFloat = 10
        static let card: CGFloat = 14
    }

    private static func adaptive(
        light: UInt32, dark: UInt32,
        lightAlpha: CGFloat = 1, darkAlpha: CGFloat = 1
    ) -> Color {
        #if canImport(UIKit)
        return Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: dark, alpha: darkAlpha)
                : UIColor(hex: light, alpha: lightAlpha)
        })
        #elseif canImport(AppKit)
        return Color(NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return isDark ? NSColor(hex: dark, alpha: darkAlpha) : NSColor(hex: light, alpha: lightAlpha)
        })
        #else
        return Color(hex: light)
        #endif
    }
}

extension View {
    /// A card that asks for an action (a question, a secret, a plan, a
    /// connection): the raised surface and its ring, per the design system.
    /// Passive fills inside the transcript (bubbles, chips) are `Theme.sunken`.
    func raisedCard(cornerRadius: CGFloat = 14) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return background(Theme.raised, in: shape)
            .overlay(shape.strokeBorder(Theme.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.06), radius: 3, y: 1)
    }

    /// The filled call-to-action. The app tints with `Theme.heading`, which
    /// is white in the dark — the color `.borderedProminent` draws its label
    /// in — so the fill takes the brand instead.
    func prominentButton() -> some View {
        buttonStyle(DesignPrimaryButtonStyle())
    }

    /// Liquid Glass on iOS 26 and later; a material in the same shape before.
    @ViewBuilder
    func glass(interactive: Bool = false, in shape: some Shape) -> some View {
        if #available(iOS 26, *) {
            glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
        } else {
            background(.regularMaterial, in: shape)
        }
    }

    /// The glass call-to-action on iOS 26; the bordered one before it.
    @ViewBuilder
    func glassProminentButton() -> some View {
        if #available(iOS 26, *) {
            buttonStyle(.glassProminent)
        } else {
            buttonStyle(.borderedProminent)
        }
    }
}

extension Theme {
    /// Chat typography. Semantic text styles, so the whole scale follows
    /// Dynamic Type; sizes in the comments are the default (Large) ones.
    enum Text {
        /// Message prose — assistant answers and user bubbles. 16pt.
        static let body = Font.callout
        /// Supporting prose: thinking, plan steps, tool titles. 13pt.
        static let secondary = Font.footnote
        /// Activity and status lines. 13pt.
        static let label = Font.footnote
        /// Badges, timestamps and counters. 12pt.
        static let caption = Font.caption
        /// Chevrons and other glyphs set beside caption text. 11pt.
        static let micro = Font.caption2

        static func mono(_ style: Font.TextStyle) -> Font { .system(style, design: .monospaced) }

        /// Extra leading under each line of prose. CJK sets tighter than
        /// Latin at the same size and needs the room; it matches what the
        /// Markdown renderer puts between its own lines.
        static let leading: CGFloat = 4

        #if canImport(UIKit)
        /// The Markdown renderer is themed with `UIFont`s; these resolve the
        /// same styles at the reader's current text size.
        static func uiFont(_ style: UIFont.TextStyle, weight: UIFont.Weight = .regular) -> UIFont {
            let scaled = UIFont.preferredFont(forTextStyle: style)
            guard weight != .regular else { return scaled }
            return .systemFont(ofSize: scaled.pointSize, weight: weight)
        }

        static func italicUIFont(_ style: UIFont.TextStyle) -> UIFont {
            let scaled = UIFont.preferredFont(forTextStyle: style)
            guard let descriptor = scaled.fontDescriptor.withSymbolicTraits(.traitItalic) else { return scaled }
            return UIFont(descriptor: descriptor, size: scaled.pointSize)
        }

        static func monoUIFont(_ style: UIFont.TextStyle) -> UIFont {
            .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: style).pointSize, weight: .regular)
        }
        #endif
    }
}

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity
        )
    }
}

#if canImport(UIKit)
private extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}
#elseif canImport(AppKit)
private extension NSColor {
    convenience init(hex: UInt32, alpha: CGFloat) {
        self.init(
            srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}
#endif

extension View {
    /// Centers the content in a column no wider than comfortable reading,
    /// for wide windows. Narrower windows are unaffected.
    func readableWidth() -> some View {
        frame(maxWidth: 720).frame(maxWidth: .infinity)
    }
}

/// Shared filled action: ink, 10pt corners and a stable native touch target.
struct DesignPrimaryButtonStyle: ButtonStyle {
    var minimumHeight: CGFloat = 48
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.callout.weight(.medium))
            .padding(.horizontal, 16)
            .frame(minHeight: minimumHeight)
            .foregroundStyle(enabled ? Theme.surface : Theme.muted)
            .background(enabled ? Theme.heading : Theme.sunken, in: RoundedRectangle(cornerRadius: 10))
            .scaleEffect(configuration.isPressed && enabled ? 0.97 : 1)
    }
}

/// The quieter answer beside the filled one: the sunken fill, the heading's ink.
struct DesignSecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.callout.weight(.medium))
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .foregroundStyle(enabled ? Theme.heading : Theme.muted)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: Theme.Radius.button))
            .scaleEffect(configuration.isPressed && enabled ? 0.97 : 1)
    }
}

struct SetupEmptyState: View {
    let title: LocalizedStringKey
    let message: LocalizedStringKey
    let actionTitle: LocalizedStringKey
    let action: () -> Void
    var body: some View {
        VStack(spacing: 16) {
            Image("NuphosMark").resizable().scaledToFit().frame(width: 40, height: 40).accessibilityHidden(true)
            Text(title).font(.title3.weight(.semibold)).foregroundStyle(Theme.heading)
            Text(message).font(.callout).foregroundStyle(Theme.body).multilineTextAlignment(.center)
            Button(actionTitle, action: action).prominentButton().padding(.top, 4)
        }
        .padding(24).frame(maxWidth: 400).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// An empty Bots, Tasks or Inbox page: the tab's icon, a title and a line on what shows up here,
/// on the page's canvas, so the three tabs read the same when there is nothing in them.
struct PageEmptyState<Actions: View>: View {
    /// An asset name, such as the tab's own icon.
    let image: String
    let title: LocalizedStringKey
    let message: LocalizedStringKey
    var identifier = "page.empty"
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        VStack(spacing: 16) {
            Image(image)
                .resizable().scaledToFit().frame(width: 32, height: 32)
                .foregroundStyle(Theme.muted)
                .accessibilityHidden(true)
            Text(title)
                .font(.title3.weight(.semibold)).foregroundStyle(Theme.heading)
                .multilineTextAlignment(.center)
            Text(message)
                .font(.callout).foregroundStyle(Theme.body).multilineTextAlignment(.center)
            actions()
        }
        .padding(24).frame(maxWidth: 400)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(identifier)
    }
}

extension PageEmptyState where Actions == EmptyView {
    init(image: String, title: LocalizedStringKey, message: LocalizedStringKey, identifier: String = "page.empty") {
        self.init(image: image, title: title, message: message, identifier: identifier) { EmptyView() }
    }
}

/// The viewer's choice of light or dark. System follows the device.
enum AppTheme: String, CaseIterable, Identifiable {
    case system, light, dark
    static let storageKey = "appTheme"
    var id: String { rawValue }
    var title: LocalizedStringKey {
        switch self { case .system: "System"; case .light: "Light"; case .dark: "Dark" }
    }
    /// nil lets the device decide.
    var colorScheme: ColorScheme? {
        switch self { case .system: nil; case .light: .light; case .dark: .dark }
    }
}

/// Applies the saved theme to everything under it, sheets included.
///
/// On iOS the window's `overrideUserInterfaceStyle` is set directly: SwiftUI's
/// `preferredColorScheme` applied Light but then ignored a later switch back to Dark.
struct AppThemeModifier: ViewModifier {
    @AppStorage(AppTheme.storageKey) private var theme = AppTheme.system.rawValue

    func body(content: Content) -> some View {
        #if canImport(UIKit)
        content.background(WindowStyleSetter(style: Self.style(theme)))
        #else
        content.preferredColorScheme((AppTheme(rawValue: theme) ?? .system).colorScheme)
        #endif
    }

    #if canImport(UIKit)
    private static func style(_ raw: String) -> UIUserInterfaceStyle {
        switch AppTheme(rawValue: raw) ?? .system {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }
    #endif
}

#if canImport(UIKit)
/// Reaches the hosting window and sets its interface style whenever `style` changes.
private struct WindowStyleSetter: UIViewRepresentable {
    let style: UIUserInterfaceStyle

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        // The view has no window until it is installed, so set on the next turn.
        DispatchQueue.main.async {
            guard let window = view.window else { return }
            for w in window.windowScene?.windows ?? [window] { w.overrideUserInterfaceStyle = style }
        }
    }
}
#endif

/// The disc behind a Bot's character: its scene when it picked one, else its tint.
struct AvatarBackground: View {
    let name: String?

    var body: some View {
        if let scene = BotAvatars.scene(name) {
            Image(scene).resizable().scaledToFill().clipShape(Circle())
        } else {
            Circle().fill(Theme.avatarBackground(name))
        }
    }
}
