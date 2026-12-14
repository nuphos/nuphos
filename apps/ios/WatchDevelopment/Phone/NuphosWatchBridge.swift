import Combine
import SwiftUI
import WatchConnectivity

/// Deliberately tied to the current in-memory iPhone session. A different
/// account, team or process must explicitly choose a conversation again.
@MainActor
final class NuphosWatchBridge: NSObject, ObservableObject, WCSessionDelegate {
    static let shared = NuphosWatchBridge()

    @Published private(set) var selected: LiveTarget?
    @Published private(set) var paired = false
    @Published private(set) var appInstalled = false
    @Published private(set) var reachable = false
    @Published private(set) var activated = false
    let supported = WCSession.isSupported()
    var installed: Bool { paired && appInstalled }
    var link: WatchLink {
        WatchLink(supported: supported, activated: activated, paired: paired,
                  appInstalled: appInstalled, reachable: reachable)
    }
    @Published private(set) var available = false
    private weak var auth: AuthSession?
    private weak var store: AgentStore?
    private var generation: Int?
    private var scope: WatchScope?
    private var client: WatchConversationClient?
    @Published private(set) var menu: CompanionMenu?
    private var hub: InboxHub?
    /// The pages the person ticked in Settings. Off sections are never served.
    @Published private(set) var sections = WatchSections.stored()

    private override init() {
        super.init()
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

    static func supportedOrigin(for token: String?) -> URL? {
        var preview: URL?
        #if DEBUG && targetEnvironment(simulator)
        if PreviewIsolation.isActive { preview = PreviewIsolation.apiBase }
        #endif
        return WatchScope.server(signedIn: NuphosAPI.baseURL(for: token),
                                 active: NuphosAPI.baseURL, preview: preview)
    }

    static func scope(auth: AuthSession, store: AgentStore?) -> WatchScope? {
        guard let store, let team = store.selectedTeam?.id, !team.isEmpty,
              let user = auth.user?.id, !user.isEmpty,
              let token = auth.token, !token.isEmpty, token == store.token,
              !auth.unverified, auth.aiConsentAccepted, auth.aiConsentError == nil,
              auth.aiConsentVersion == AccountAPI.aiConsentVersion,
              let origin = supportedOrigin(for: token) else { return nil }
        return WatchScope(team: team, account: user, base: origin)
    }

    func bind(auth: AuthSession, store: AgentStore?) {
        let next = Self.scope(auth: auth, store: store)
        if self.auth === auth, self.store === store, generation == auth.generation,
           next == scope, client != nil { return }
        clear()
        guard let next, let token = auth.token else { return }
        self.auth = auth
        self.store = store
        generation = auth.generation
        scope = next
        let configuration = URLSessionConfiguration.ephemeral
        #if DEBUG && targetEnvironment(simulator)
        if PreviewIsolation.isActive { configuration.protocolClasses = [PreviewTransport.self] }
        #endif
        client = WatchConversationClient(tenant: next, bearer: token,
                                         consentVersion: AccountAPI.aiConsentVersion, configuration: configuration)
        available = true
    }

    func clear() {
        client?.stop()
        client = nil
        auth = nil
        store = nil
        generation = nil
        scope = nil
        available = false
        unlink()
    }

    func enable() {
        guard valid, menu == nil else { return }
        menu = CompanionMenu()
        hub = sections.inbox ? InboxHub() : nil
        notifyWatch()
    }

    /// Applies at once. A fresh menu revokes every handle the watch holds, and the
    /// new context makes the watch drop the pages and caches of what went off.
    /// The last section cannot be turned off, so the watch always has a page.
    func set(_ section: PickerSection, on: Bool) {
        let next = sections.setting(section, on)
        guard next != sections, !next.list.isEmpty else { return }
        sections = next
        next.save()
        if menu != nil {
            menu = CompanionMenu()
            hub = next.inbox ? InboxHub() : nil
            selected = nil
        }
        notifyWatch()
    }

    func unlink() {
        menu = nil
        hub = nil
        selected = nil
        notifyWatch()
    }

    private var valid: Bool {
        guard let auth, let scope, generation == auth.generation else { return false }
        return Self.scope(auth: auth, store: store) == scope
    }

    private func reply(_ query: LiveQuery) async -> Data {
        func encode(_ value: LiveReply.Value) -> Data {
            LiveReply(nonce: query.nonce, result: value).encoded()
        }
        guard valid else { clear(); return encode(.failure(.login)) }
        guard let menu, let client, let scope else { return encode(.failure(.stopped)) }
        func sameMenu() -> Bool { self.valid && self.menu === menu && self.client === client }
        do {
            switch query.live {
            case .directory(let more):
                guard sections.bots else { return encode(.failure(.changed)) }
                selected = nil
                let result = try await menu.page(more, fetch: { cursor in
                    try await client.choices(account: scope.account, cursor: cursor)
                }, valid: sameMenu)
                return encode(result)
            case .groups(let more):
                guard sections.allows(.groups) else { return encode(.failure(.changed)) }
                selected = nil
                let result = try await menu.page(more, section: .groups, fetch: { cursor in
                    try await client.groups(account: scope.account, cursor: cursor,
                                            policy: GroupPolicy.access, valid: sameMenu)
                }, valid: sameMenu)
                return encode(result)
            case .choose(let handle):
                selected = nil
                let target = try await menu.open(handle, api: client, valid: sameMenu)
                selected = target
                return encode(.target(target))
            case .status: return encode(.target(selected))
            case .photo(let handle, let face):
                let data: Data?
                if let face { data = await menu.facePhoto(handle, face: face) } else { data = menu.photo(handle) }
                guard let data, sameMenu() else { return encode(.failure(.changed)) }
                return encode(.photo(data))
            case .inbox:
                guard let hub else { return encode(.failure(.changed)) }
                return encode(.inbox(try await hub.snapshot(api: client, valid: sameMenu)))
            case .inboxAct(let handle, let check, let act):
                guard let hub else { return encode(.failure(.changed)) }
                return encode(.inboxDone(try await hub.act(handle, check: check, act: act, api: client, valid: sameMenu)))
            default: break
            }
        } catch let problem as LiveProblem {
            return encode(.failure(problem))
        } catch { return encode(.failure(.changed)) }
        guard let router = menu.router else { return encode(.failure(.changed)) }
        let value = await router.route(query) {
            sameMenu() && menu.router === router ? router.destination : nil
        }
        guard sameMenu(), menu.router === router else { return encode(.failure(.changed)) }
        if case .failure(let reason) = value, [.denied, .login, .consent].contains(reason) {
            unlink()
        }
        return encode(value)
    }

    /// Reads what the system knows about the watch. Also the "check again" button.
    func recheck() {
        guard supported else { return }
        let session = WCSession.default
        if session.activationState != .activated { session.activate() }
        notifyWatch()
    }

    private func readState(_ session: WCSession) {
        activated = session.activationState == .activated
        paired = activated && session.isPaired
        appInstalled = activated && session.isWatchAppInstalled
        reachable = activated && session.isReachable
    }

    private func notifyWatch() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        readState(session)
        guard session.activationState == .activated else { return }
        guard installed else { return }
        let revision = valid ? (menu.map { $0.revision.uuidString } ?? "off") : "off"
        let context: [String: Any] = ["companionRevision": revision, "companionSections": sections.wire]
        if !NSDictionary(dictionary: session.applicationContext).isEqual(to: context) {
            try? session.updateApplicationContext(context)
        }
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
                             error: Error?) {
        Task { @MainActor in self.notifyWatch() }
    }

    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in
            if !session.isPaired || !session.isWatchAppInstalled { self.unlink() }
            self.notifyWatch()
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in self.notifyWatch() }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {
        Task { @MainActor in self.unlink() }
    }

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        Task { @MainActor in self.unlink(); session.activate() }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessageData data: Data,
                             replyHandler: @escaping (Data) -> Void) {
        guard data.count <= 32768 else { replyHandler(Data()); return }
        Task { @MainActor in
            guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
                  let query = try? JSONDecoder().decode(LiveQuery.self, from: data) else {
                replyHandler(Data())
                return
            }
            replyHandler(await self.reply(query))
        }
    }
}
