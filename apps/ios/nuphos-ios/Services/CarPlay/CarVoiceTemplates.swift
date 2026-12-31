#if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
import CarPlay
import SwiftUI
import UIKit

@MainActor @available(iOS 26.4, *)
enum CarVoiceTemplates {
    enum Status: String, CaseIterable {
        case connecting, listening, thinking, speaking, muted

        var title: String {
            switch self {
            case .connecting: return String(localized: "Connecting…")
            case .listening: return String(localized: "Listening")
            case .thinking: return String(localized: "Thinking…")
            case .speaking: return String(localized: "Speaking")
            case .muted: return String(localized: "Muted")
            }
        }

        init(phase: LiveVoiceSession.Phase?, muted: Bool) {
            switch phase {
            case .listening: self = muted ? .muted : .listening
            case .thinking: self = muted ? .muted : .thinking
            case .speaking: self = muted ? .muted : .speaking
            default: self = .connecting
            }
        }
    }

    static func tabs(recents: CPListTemplate, bots: CPListTemplate) -> CPTabBarTemplate {
        recents.tabTitle = String(localized: "Recent Calls")
        recents.tabImage = UIImage(systemName: "clock.arrow.circlepath")
        bots.tabTitle = String(localized: "Bots")
        bots.tabImage = UIImage(systemName: "person.crop.circle")
        return CPTabBarTemplate(templates: [recents, bots])
    }

    static func configure(_ list: CPListTemplate, state: CarVoiceDirectory,
                          retry: @escaping @MainActor () -> Void) {
        list.emptyViewTitleVariants = state.title.isEmpty ? [] : [state.title]
        list.emptyViewSubtitleVariants = state.subtitle.map { [$0] } ?? []
        list.showsSpinnerWhileEmpty = state == .loading
        list.trailingNavigationBarButtons = state.retryable ? [
            CPBarButton(title: String(localized: "Retry")) { _ in retry() }
        ] : []
    }

    // CarPlay chooses among alternatives, not between pieces of a title.
    // Single-line displays can fall back to the state without losing it to a long name.
    static func titles(name: String, state: String) -> [String] {
        let oneLine = name.split(whereSeparator: { $0.isNewline }).joined(separator: " ")
        return oneLine.isEmpty ? [state] : [oneLine + "\n" + state, state]
    }

    static func panel(name: String, avatar: UIImage, failure: String? = nil) -> CPVoiceControlTemplate {
        let statuses = failure.map { [("failure", $0)] } ?? Status.allCases.map { ($0.rawValue, $0.title) }
        let states = statuses.map { status, title in
            let variants = titles(name: name, state: title)
            if #available(iOS 27.0, *) {
                return CPVoiceControlState(identifier: status, titleVariants: variants,
                    image: avatar, backgroundImage: callBackground, repeats: false)
            }
            return CPVoiceControlState(identifier: status, titleVariants: variants,
                                        image: avatar, repeats: false)
        }
        return CPVoiceControlTemplate(voiceControlStates: states)
    }

    // The head unit selects the appearance independently of the phone.
    static let callBackground: UIImage = {
        let asset = UIImageAsset()
        let color = UIColor(Theme.canvas)
        let size = CGSize(width: 64, height: 64)
        let format = UIGraphicsImageRendererFormat()
        format.opaque = true
        format.scale = 1
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            let swatch = renderer.image { context in
                color.resolvedColor(with: traits).setFill()
                context.fill(CGRect(origin: .zero, size: size))
            }
            asset.register(swatch, with: traits)
        }
        return asset.image(with: UITraitCollection.current)
    }()

    static func microphone(muted: Bool, action: @escaping @MainActor () -> Void) -> CPBarButton {
        let label = muted ? String(localized: "Unmute microphone") : String(localized: "Mute microphone")
        let symbol = muted ? "mic.slash.fill" : "mic.fill"
        guard let image = UIImage(systemName: symbol) else { return CPBarButton(title: label) { _ in action() } }
        let icon = muted ? image.withTintColor(.systemRed, renderingMode: .alwaysOriginal) : image
        icon.accessibilityLabel = label
        return CPBarButton(image: icon) { _ in action() }
    }
}
#endif
