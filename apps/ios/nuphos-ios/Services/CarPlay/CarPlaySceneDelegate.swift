#if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
import CarPlay
import Observation
import UIKit

@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate, CPInterfaceControllerDelegate {
    private typealias Target = CarVoiceFlow.Target
    private let voice = CarVoiceConnection.shared
    private var id = UUID()
    private var controller: CPInterfaceController?
    private var list: CPListTemplate?
    private var recentList: CPListTemplate?
    private var lastRecent: [CarVoiceHistory.Row] = []
    private var failurePanel: CPVoiceControlTemplate?
    private var failureScope: CarVoiceFlow.Scope?
    private var lastScope: CarVoiceFlow.Scope?
    private var lastItems: [Target] = []
    private var lastDirectory: CarVoiceDirectory?
    private var lastMicrophoneHint: String?
    private var panel: CPVoiceControlTemplate?
    private var presenting = false
    private var inCarApp = true
    private weak var carScene: CPTemplateApplicationScene?
    private var lastState: String?
    private var retry: Task<Void, Never>?
    private var observation = UUID()

    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect controller: CPInterfaceController) {
        id = UUID()
        carScene = scene
        NotificationCenter.default.addObserver(self, selector: #selector(consentRequired),
            name: TeamTextTransport.noticeRequired, object: nil)
        voice.connect(id)
        self.controller = controller
        controller.delegate = self
        let bots = CPListTemplate(title: String(localized: "Bots"), sections: [])
        let recent = CPListTemplate(title: String(localized: "Recent Calls"), sections: [])
        bots.emptyViewTitleVariants = [voice.emptyTitle]
        recent.emptyViewTitleVariants = [voice.emptyTitle]
        list = bots
        recentList = recent
        let root: CPTemplate
        if #available(iOS 26.4, *) {
            root = CarVoiceTemplates.tabs(recents: recent, bots: bots)
        } else {
            root = bots
        }
        inCarApp = true
        controller.setRootTemplate(root, animated: false) { [weak self] ok, _ in
            if ok { self?.update() }
        }
    }

    func templateApplicationScene(_ scene: CPTemplateApplicationScene,
                                  didDisconnectInterfaceController controller: CPInterfaceController) {
        guard self.controller === controller else { return }
        disconnect()
    }

    func sceneDidDisconnect(_ scene: UIScene) { disconnect() }

    @objc private nonisolated func consentRequired() {
        Task { @MainActor [weak self] in
            guard let self, voice.connection == id else { return }
            voice.consentRequired()
        }
    }

    private func disconnect() {
        NotificationCenter.default.removeObserver(self, name: TeamTextTransport.noticeRequired, object: nil)
        observation = UUID()
        voice.disconnect(id)
        retry?.cancel()
        controller?.delegate = nil
        carScene = nil
        controller = nil
        list = nil
        panel = nil
        lastItems = []
        recentList = nil
        lastRecent = []
        lastDirectory = nil
        failurePanel = nil
        failureScope = nil
        lastMicrophoneHint = nil
        lastScope = nil
        lastState = nil
        presenting = false
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        inCarApp = false
        if voice.connection == id { voice.finish(.carBackground) }
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        inCarApp = true
        if voice.connection == id {
            voice.refreshMicrophone()
            voice.loadIfNeeded()
        }
        // Some head units discard the modal while showing navigation.
        // Restore just its controls; never start another call on return.
        if !presenting, let panel, controller?.presentedTemplate !== panel {
            self.panel = nil
            lastState = nil
        }
        update()
    }

    // Re-arm after each change. Do not poll or replace an unchanged list under the rotary focus.
    private func update() {
        guard controller != nil, voice.connection == id, let list else { return }
        voice.reconcile()
        let stamp = UUID()
        observation = stamp
        withObservationTracking {
            _ = voice.scope
            _ = voice.flow.current
            _ = voice.call?.startedAt
            _ = voice.call?.phase
            _ = voice.call?.isMuted
            _ = voice.channel?.botId
            _ = voice.channel?.readOnly
            _ = voice.message
            _ = voice.microphoneHint
            if voice.flow.current == nil {
                _ = voice.targets
                _ = voice.emptyTitle
            }
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.observation == stamp else { return }
                self.update()
            }
        }
        guard #available(iOS 26.4, *) else {
            list.emptyViewTitleVariants = [String(localized: "Requires iOS 26.4 or later")]
            return
        }
        if let failurePanel, failureScope != voice.scope {
            self.failurePanel = nil
            failureScope = nil
            if controller?.presentedTemplate === failurePanel {
                controller?.dismissTemplate(animated: false) { [weak self] _, _ in self?.update() }
            }
        }
        if let current = voice.flow.current {
            if let panel {
                if !presenting && inCarApp { showStatus(on: panel, for: current) }
            } else if inCarApp {
                show(current)
            }
            return
        }
        if let panel, !presenting {
            self.panel = nil
            lastState = nil
            retry?.cancel()
            if controller?.presentedTemplate === panel {
                controller?.dismissTemplate(animated: false) { [weak self] _, _ in self?.update() }
                return
            }
        }
        let targets = voice.targets
        let scope = voice.scope
        let state = voice.directory(empty: targets.isEmpty)
        let items = state == .ready ? targets : []
        let history = voice.history.rows(scope, targets: items)
        let hint = voice.microphoneHint
        guard let recentList else { return }
        let changed = lastItems != items || lastScope != scope || lastDirectory != state || hint != lastMicrophoneHint
        let retryLoading: @MainActor () -> Void = { [weak self] in
            guard let self, voice.connection == id, inCarApp,
                  voice.directory(empty: voice.targets.isEmpty).retryable else { return }
            voice.loadIfNeeded()
            update()
        }
        if changed {
            lastMicrophoneHint = hint
            lastDirectory = state
            lastItems = items
            lastScope = scope
            CarVoiceTemplates.configure(list, state: state, retry: retryLoading)
            list.updateSections(scope.map { sections(items, scope: $0) } ?? [])
        }
        if changed || history != lastRecent {
            lastRecent = history
            CarVoiceTemplates.configure(recentList, state: state.forRecents(empty: history.isEmpty),
                                        retry: retryLoading)
            recentList.updateSections(scope.map { recentSections(history, scope: $0) } ?? [])
        }
        guard inCarApp, !presenting, let controller, controller.presentedTemplate == nil,
              voice.message != nil, let notice = voice.takeMessage() else { return }
        if let attempt = voice.failedAttempt, scope == attempt.scope,
           let target = targets.first(where: { $0.bot == attempt.target.bot }) {
            let error = CarVoiceTemplates.panel(name: target.name, avatar: portrait(target), failure: notice)
            failurePanel = error
            failureScope = scope
            error.leadingNavigationBarButtons = [CPBarButton(title: String(localized: "Back")) { [weak self, weak error] _ in
                guard let self, let error, self.failurePanel === error,
                      self.controller?.presentedTemplate === error else { return }
                self.controller?.dismissTemplate(animated: false) { [weak self] _, _ in self?.update() }
            }]
            controller.presentTemplate(error, animated: false) { [weak self, weak error] shown, _ in
                guard let self, let error, self.failurePanel === error, !shown else { return }
                self.failurePanel = nil
                self.failureScope = nil
                self.showNotice(notice)
            }
        } else {
            showNotice(notice)
        }
    }

    private func showNotice(_ notice: String) {
        let ok = CPAlertAction(title: String(localized: "Back"), style: .cancel) { _ in }
        controller?.presentTemplate(CPAlertTemplate(titleVariants: [notice], actions: [ok]),
                                    animated: true, completion: nil)
    }

    private func select(_ target: Target, scope: CarVoiceFlow.Scope) {
        guard inCarApp, let controller, controller.presentedTemplate == nil,
              voice.connection == id, voice.scope == scope, voice.flow.current == nil else { return }
        _ = voice.begin(target, scope: scope)
        update()
    }

    private func recentSections(_ entries: [CarVoiceHistory.Row], scope: CarVoiceFlow.Scope) -> [CPListSection] {
        let rows = entries.prefix(CPListTemplate.maximumItemCount).map { entry in
            let item = CPListItem(text: entry.target.name, detailText: CarVoiceHistory.label(entry.connectedAt),
                                  image: portrait(entry.target), accessoryImage: UIImage(systemName: "phone.fill"),
                                  accessoryType: .none)
            item.isEnabled = voice.microphoneHint == nil
            item.handler = { [weak self] _, done in
                defer { done() }
                self?.select(entry.target, scope: scope)
            }
            return item
        }
        guard !rows.isEmpty else { return [] }
        return [CPListSection(items: rows, header: voice.microphoneHint, sectionIndexTitle: nil)]
    }

    private func portrait(_ target: Target) -> UIImage {
        let fallback = BotAvatars.file(for: target.bot).replacingOccurrences(of: ".svg", with: "")
        let name = target.avatar.flatMap { BotAvatars.asset(named: $0) == nil ? nil : $0 } ?? fallback
        return BotAvatars.notificationPNG(avatar: name, provider: nil, background: target.background)
            .flatMap { UIImage(data: $0, scale: 3) } ?? UIImage(systemName: "person.crop.circle")!
    }

    @available(iOS 26.4, *)
    private func sections(_ items: [Target], scope: CarVoiceFlow.Scope) -> [CPListSection] {
        let groups = [items.filter(\.pinned), items.filter { !$0.pinned }]
        var rows: [CPListImageRowItem] = []
        let width = max(1, min(4, Int(CPMaximumNumberOfGridImages)))
        for (i, group) in groups.enumerated() {
            for start in stride(from: 0, to: group.count, by: width) {
                if rows.count >= CPListTemplate.maximumItemCount { break }
                let slice = Array(group.dropFirst(start).prefix(width))
                let elements = slice.map {
                    CPListImageRowItemImageGridElement(image: portrait($0), imageShape: .circular,
                                                       title: $0.name, accessorySymbolName: nil)
                }
                let heading = i == 0 ? String(localized: "Pinned") : groups[0].isEmpty ? String(localized: "Bots") : String(localized: "Other Bots")
                let row = CPListImageRowItem(text: start == 0 ? heading : nil, imageGridElements: elements,
                                             allowsMultipleLines: false)
                row.isEnabled = voice.microphoneHint == nil
                row.listImageRowHandler = { [weak self] _, index, done in
                    defer { done() }
                    guard slice.indices.contains(index) else { return }
                    self?.select(slice[index], scope: scope)
                }
                rows.append(row)
            }
        }
        // Unlike a modal alert this hint cannot trap the car UI behind an OK
        // action when the driver grants permission on the phone.
        guard !rows.isEmpty else { return [] }
        if let hint = voice.microphoneHint {
            return [CPListSection(items: rows, header: hint, sectionIndexTitle: nil)]
        }
        return [CPListSection(items: rows)]
    }

    @available(iOS 26.4, *)
    private func show(_ attempt: CarVoiceFlow.Attempt) {
        guard let controller, !presenting, controller.presentedTemplate == nil else { return }
        let screen = CarVoiceTemplates.panel(name: attempt.target.name, avatar: portrait(attempt.target))
        panel = screen
        presenting = true
        screen.leadingNavigationBarButtons = [CPBarButton(title: String(localized: "Cancel")) { [weak self] _ in
            guard let self, voice.flow.current == attempt else { return }
            voice.finish(.hangUp)
        }]
        controller.presentTemplate(screen, animated: true) { [weak self, weak screen] ok, _ in
            guard let self, let screen, panel === screen else { return }
            presenting = false
            if voice.flow.current == attempt {
                if ok {
                    if voice.call == nil { voice.dial(attempt) }
                } else {
                    voice.finish(.hangUp, notice: String(localized: "Can’t display call controls"))
                }
            }
            update()
        }
    }

    @available(iOS 26.4, *)
    private func showStatus(on screen: CPVoiceControlTemplate, for attempt: CarVoiceFlow.Attempt) {
        let active = voice.call?.startedAt != nil
        let muted = voice.call?.isMuted == true
        let title = CarVoiceTemplates.Status(phase: voice.call?.phase, muted: muted).rawValue
        let state = "\(active)-\(title)"
        guard lastState != state else { return }
        lastState = state
        screen.leadingNavigationBarButtons.first?.title = active ? String(localized: "End call") : String(localized: "Cancel")
        if active {
            screen.trailingNavigationBarButtons = [CarVoiceTemplates.microphone(muted: muted) { [weak self] in
                guard let self, voice.flow.current == attempt else { return }
                voice.call?.toggleMute()
            }]
        }
        screen.activateVoiceControlState(withIdentifier: title)
        // CarPlay rate-limits rapid state changes. Reconcile the final state after a burst.
        retry?.cancel()
        retry = Task { @MainActor [weak self, weak screen] in
            do { try await Task.sleep(for: .milliseconds(750)) } catch { return }
            guard let self, let screen, panel === screen, voice.flow.current == attempt,
                  screen.activeStateIdentifier != title else { return }
            screen.activateVoiceControlState(withIdentifier: title)
        }
    }

    func templateDidDisappear(_ template: CPTemplate, animated: Bool) {
        if template === failurePanel { failurePanel = nil; failureScope = nil; return }
        guard template === panel else { return }
        Task { @MainActor [weak self] in
            // Distinguish a system transition from dismissing the controls in our app.
            guard let self, template === panel, controller?.presentedTemplate !== template else { return }
            panel = nil
            lastState = nil
            if inCarApp && carScene?.activationState == .foregroundActive && voice.connection == id {
                voice.finish(.hangUp)
            }
        }
    }
}
#endif
