#if canImport(CarPlay)
import CarPlay
import UIKit

/// Nuphos on CarPlay (#7673): which Bots want the driver, which are working, and the latest
/// post of one read aloud with the device's voice (#6007). It only shows and reads what the
/// widgets already have, so nothing here types, sends or answers; that stays on the phone.
/// CarPlay starts it only once Apple grants the app a CarPlay entitlement.
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    /// While a CarPlay screen is connected, a reading goes on with the phone locked.
    @MainActor static private(set) var isConnected = false

    private var controller: CPInterfaceController?
    private var timer: Timer?

    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect interfaceController: CPInterfaceController) {
        controller = interfaceController
        Self.isConnected = true
        interfaceController.setRootTemplate(list(), animated: false, completion: nil)
        // Pushes patch the snapshot while the screen is up.
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
    }

    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController interfaceController: CPInterfaceController) {
        timer?.invalidate()
        controller = nil
        Self.isConnected = false
        ReadAloud.shared.stop()
    }

    @MainActor private func refresh() {
        guard let template = controller?.rootTemplate as? CPListTemplate else { return }
        template.updateSections(sections())
    }

    private func list() -> CPListTemplate {
        let template = CPListTemplate(title: String(localized: "Bots"), sections: sections())
        template.emptyViewTitleVariants = [String(localized: "All caught up")]
        return template
    }

    private func sections() -> [CPListSection] {
        let bots = CarPlayBots.sections(of: BotWidgetSnapshot.load())
        return [
            CPListSection(items: bots.needsYou.map(item), header: String(localized: "Needs you"), sectionIndexTitle: nil),
            CPListSection(items: bots.recent.map(item), header: String(localized: "Recent"), sectionIndexTitle: nil),
        ].filter { !$0.items.isEmpty }
    }

    private func item(_ bot: BotWidgetSnapshot.Bot) -> CPListItem {
        let item = CPListItem(text: bot.name, detailText: CarPlayBots.status(of: bot))
        item.accessoryType = .disclosureIndicator
        item.handler = { [weak self] _, done in
            self?.controller?.pushTemplate(Self.detail(of: bot), animated: true, completion: nil)
            done()
        }
        return item
    }

    private static func detail(of bot: BotWidgetSnapshot.Bot) -> CPInformationTemplate {
        let post = bot.lastMessage ?? String(localized: "Nothing to read yet.")
        let read = CPTextButton(title: String(localized: "Read aloud"), textStyle: .normal) { _ in
            guard let text = bot.lastMessage else { return }
            ReadAloud.shared.read(text, messageId: "carplay-\(bot.sessionId)", sessionId: bot.sessionId)
        }
        return CPInformationTemplate(
            title: bot.name, layout: .leading,
            items: [CPInformationItem(title: CarPlayBots.status(of: bot), detail: post)], actions: [read])
    }
}
#endif
