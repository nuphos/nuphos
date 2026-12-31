#if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
import AVFAudio
import Foundation
import Observation
import SwiftUI

/// Both scenes share the signed-in workspace and its data sharing choices.
/// Neither the chat view nor the foreground state of its window owns this call.
@MainActor @Observable
final class CarVoiceConnection {
    static let shared = CarVoiceConnection()
    typealias Attempt = CarVoiceFlow.Attempt
    typealias Target = CarVoiceFlow.Target

    private weak var auth: AuthSession?
    private weak var store: AgentStore?
    private let startup: CarVoiceBootstrap
    @ObservationIgnored private var carStore: AgentStore?
    @ObservationIgnored private var load: Task<Void, Never>?
    private var loading = false
    private var loadNotice: CarVoiceDirectory?
    let history: CarVoiceHistory
    @ObservationIgnored private var recorded: UUID?
    private(set) var connection: UUID?
    private(set) var flow = CarVoiceFlow()
    private(set) var call: LiveVoiceSession?
    // The session's bridge refers to these weakly. Retain them through scene changes.
    private(set) var channel: ChannelSession?
    @ObservationIgnored private var workspace: AgentStore?
    @ObservationIgnored private var preparing: Task<Void, Never>?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    private(set) var message: String?
    private(set) var failedAttempt: Attempt?
    private(set) var microphone = AVAudioApplication.shared.recordPermission
    private(set) var microphoneHint: String?

    // Permission is shared by the phone and the car. No pending dial is retained.
    func refreshMicrophone(granted: Bool? = nil) {
        if let granted { microphone = granted ? .granted : .denied }
        else { microphone = AVAudioApplication.shared.recordPermission }
        if microphone == .granted { microphoneHint = nil }
        else { _ = canUseMicrophone() }
    }

    func canUseMicrophone() -> Bool {
        guard microphone != .granted else { return true }
        microphoneHint = microphone == .denied
            ? String(localized: "When parked, enable the microphone in iPhone Settings.")
            : String(localized: "When parked, allow microphone access on iPhone.")
        return false
    }

    init(startup: CarVoiceBootstrap? = nil, history: CarVoiceHistory? = nil) {
        self.startup = startup ?? .shared
        self.history = history ?? CarVoiceHistory()
    }

    #if DEBUG
    // Inject an already connected session to exercise background events without a live call.
    init(connectedCall: LiveVoiceSession, activeFlow: CarVoiceFlow, history: CarVoiceHistory,
         startup: CarVoiceBootstrap? = nil, store: AgentStore? = nil) {
        self.history = history
        self.startup = startup ?? .shared
        self.auth = startup?.auth
        self.store = store
        self.flow = activeFlow
        self.call = connectedCall
        self.connection = activeFlow.current?.scope.connection
    }
    #endif

    func attach(_ auth: AuthSession, store: AgentStore) {
        guard auth.token == store.token, auth.user?.id == store.userId else { return }
        if self.auth !== auth || self.store !== store {
            finish(.accountChanged)
            self.auth = auth
            self.store = store
        }
        if connection != nil {
            carStore = store
            loadNotice = nil
        }
    }

    // A server notice may arrive while the only scene is CarPlay. Stop
    // capturing immediately, even if refreshing the account subsequently fails.
    func consentRequired() {
        guard connection != nil else { return }
        finish(.accountChanged)
        guard startup.auth.aiConsentAccepted else { return }
        Task { await startup.auth.loadAIConsent() }
    }

    func connect(_ id: UUID) {
        if let previous = connection, previous != id { disconnect(previous) }
        refreshMicrophone()
        connection = id
        message = nil
        failedAttempt = nil
        loadIfNeeded()
    }

    func loadIfNeeded() {
        guard let id = connection, load == nil, flow.current == nil else { return }
        if scope != nil, let store, store.channelsLoaded {
            carStore = store
            return
        }
        loading = true
        loadNotice = nil
        load = Task { @MainActor [weak self] in
            guard let self else { return }
            await loadWorkspace(id)
            if connection == id && !Task.isCancelled {
                loading = false
                load = nil
            }
        }
    }

    /// CarPlay can be the only foreground scene. A stored identity alone does
    /// not authorize displaying rows: wait for login validation and team access.
    func loadWorkspace(_ id: UUID) async {
        guard connection == id else { return }
        await startup.restoreIfNeeded()
        guard !Task.isCancelled, connection == id else { return }
        let session = startup.auth
        guard startup.readyForCar, let user = session.user, let token = session.token else {
            if session.unverified { loadNotice = .unavailable(String(localized: "When parked, sign in to Nuphos on iPhone.")) }
            else if session.user != nil { loadNotice = .unavailable(String(localized: "When parked, finish setup on iPhone.")) }
            return
        }
        let generation = session.generation
        let ready = startup.workspace(user: user, token: token)
        if ready.teamsPhase != .loaded {
            await ready.loadTeams()
        } else if !ready.channelsLoaded {
            await ready.loadChannels()
        }
        guard !Task.isCancelled, connection == id, session.generation == generation,
              session.token == token, session.user?.id == user.id, startup.readyForCar else { return }
        guard ready.teamsPhase == .loaded else { loadNotice = .failed(String(localized: "Check your connection and try again.")); return }
        guard let team = ready.selectedTeam, ready.teams.contains(where: { $0.id == team.id }) else {
            loadNotice = .unavailable(String(localized: "When parked, check your team on iPhone."))
            return
        }
        guard ready.channelsLoaded else { loadNotice = .failed(String(localized: "Check your connection and try again.")); return }
        attach(session, store: ready)
    }

    func disconnect(_ id: UUID) {
        guard connection == id else { return }
        microphoneHint = nil
        load?.cancel()
        load = nil
        loading = false
        loadNotice = nil
        carStore = nil
        finish(.disconnect)
        connection = nil
        message = nil
        failedAttempt = nil
    }

    var scope: CarVoiceFlow.Scope? {
        guard !startup.restoring, let connection, let auth, let store, auth.aiConsentAccepted, !auth.unverified,
              let user = auth.user?.id, user == store.userId, auth.token == store.token,
              !store.token.isEmpty, let team = store.selectedTeam?.id else { return nil }
        return .init(user: user, team: team, generation: auth.generation, connection: connection)
    }

    var targets: [Target] {
        guard let scope, let store else { return [] }
        let pinned = Set(store.pins.map(\.sessionId))
        return CarVoiceFlow.ordered((store.pins + store.botsList).compactMap { row in
            guard row.teamId == nil || row.teamId == scope.team, row.readOnly != true,
                  let id = row.isBot ? row.sessionId : row.botId else { return nil }
            let bot = store.bot(of: row)
            let face = row.faces?.first
            // displayTitle may be a first message. Never use a message as a car label.
            let name = [bot?.title, face?.name, row.isBot ? row.title : nil].compactMap { $0 }.first { !$0.isEmpty } ?? String(localized: "Bot")
            return Target(bot: id, name: name, avatar: bot?.avatar ?? face?.agent?.avatar,
                          background: bot?.avatarBackground ?? face?.agent?.avatarBackground,
                          pinned: pinned.contains(row.sessionId))
        })
    }

    func directory(empty: Bool) -> CarVoiceDirectory {
        if loading { return .loading }
        if let loadNotice, scope == nil || store?.channelsLoaded != true { return loadNotice }
        guard scope != nil, let store else { return .loggedOut }
        if !store.channelsLoaded { return .loading }
        guard empty else { return .ready }
        if !store.search.isEmpty { return .unavailable(String(localized: "When parked, clear the search on iPhone.")) }
        return .noBots
    }

    var emptyTitle: String { directory(empty: true).title }

    func begin(_ target: Target, scope expected: CarVoiceFlow.Scope) -> Attempt? {
        guard scope == expected, flow.current == nil else { return nil }
        message = nil
        failedAttempt = nil
        guard LiveVoiceSession.currentCall?.isActive != true else {
            message = String(localized: "A voice call is already in progress.")
            return nil
        }
        refreshMicrophone()
        guard canUseMicrophone() else { return nil }
        let choices = targets
        guard let attempt = flow.begin(scope: expected, target: target, choices: choices) else { return nil }
        timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(40)) } catch { return }
            guard let self, flow.current == attempt, call?.startedAt == nil else { return }
            finish(.hangUp, notice: String(localized: "Connection timed out"))
        }
        return attempt
    }

    /// Start only after the car confirms its screen and cancel control are available.
    func dial(_ attempt: Attempt) {
        guard flow.accepts(attempt, in: scope), preparing == nil, call == nil, let store else { return }
        preparing = Task { [weak self] in
            guard let self else { return }
            do {
                let team = attempt.scope.team
                let bot = attempt.target.bot
                let usage = try await LiveVoiceAPI.usage(token: store.token, teamId: team)
                try check(attempt)
                guard usage.available, usage.subscribed else {
                    return finish(.hangUp, notice: String(localized: "Voice calls are unavailable for this team."))
                }
                if let limit = usage.limitSeconds, usage.usedSeconds >= limit {
                    return finish(.hangUp, notice: String(localized: "No voice minutes left"))
                }
                guard let chat = try await store.botChannel(botId: bot, beforeCreating: {
                    try self.check(attempt)
                }) else {
                    try check(attempt)
                    return finish(.hangUp, notice: String(localized: "Couldn’t open chat"))
                }
                try check(attempt)
                var refreshed = false
                await chat.refresh(force: true) { refreshed = true }
                try check(attempt)
                let offline = chat.agents.first { $0.sessionId == bot }?.presence?.state == "offline"
                guard CarVoiceFlow.callable(attempt: attempt, team: chat.teamId, bot: chat.botId,
                                             refreshed: refreshed, readOnly: chat.readOnly, offline: offline) else {
                    return finish(.hangUp, notice: String(localized: "This Bot is unavailable."))
                }
                guard LiveVoiceSession.currentCall?.isActive != true else {
                    return finish(.hangUp, notice: String(localized: "A voice call is already in progress."))
                }
                workspace = store
                channel = chat
                let session = LiveVoiceSession(token: store.token, teamId: team, channel: chat,
                                               store: store, botId: bot, fromCar: true)
                call = session
                ReadAloud.shared.stop()
                session.start(precheckedSubscribed: usage.subscribed)
            } catch {
                if flow.current == attempt { finish(.hangUp, notice: String(localized: "Couldn’t connect")) }
            }
        }
    }

    private func check(_ attempt: Attempt) throws {
        guard !Task.isCancelled, flow.accepts(attempt, in: scope) else { throw CancellationError() }
    }

    private func recordIfConnected() {
        guard let attempt = flow.current, attempt.id != recorded, let started = call?.startedAt else { return }
        history.record(attempt, startedAt: started)
        recorded = attempt.id
    }

    func reconcile() {
        guard let attempt = flow.current else { return }
        guard flow.accepts(attempt, in: scope) else { return finish(.accountChanged) }
        if let channel, channel.readOnly || channel.botId != attempt.target.bot {
            return finish(.accountChanged)
        }
        recordIfConnected()
        if let call, case .ended(let reason) = call.phase {
            let notice: String?
            switch reason {
            case .user: notice = nil
            case .minutes: notice = String(localized: "No voice minutes left")
            case .limit: notice = String(localized: "Call time limit reached")
            case .botUnavailable: notice = String(localized: "This Bot is unavailable.")
            case .subscriptionRequired: notice = String(localized: "Voice calls are unavailable for this team.")
            case .microphoneDenied: notice = String(localized: "When parked, allow microphone access on iPhone.")
            case .failed: notice = call.startedAt == nil ? String(localized: "Couldn’t connect") : String(localized: "Call interrupted. Try again later.")
            }
            finish(.hangUp, notice: notice)
        }
    }

    func finish(_ event: CarVoiceFlow.Event, notice: String? = nil) {
        // A disconnect may beat the next observation callback after setup.
        if case .accountChanged = event { recorded = nil } else { recordIfConnected() }
        let ending = flow.current
        guard flow.handle(event, connected: call?.startedAt != nil) else { return }
        timeout?.cancel()
        timeout = nil
        preparing?.cancel()
        preparing = nil
        call?.end()
        call = nil
        channel = nil
        workspace = nil
        failedAttempt = notice == nil ? nil : ending
        message = notice
    }

    func takeMessage() -> String? {
        defer { message = nil }
        return message
    }
}

struct CarVoicePhoneControls: View {
    private let voice = CarVoiceConnection.shared
    @Environment(\.scenePhase) private var phase
    @State private var requesting = false
    var body: some View {
        Group {
            if voice.connection != nil {
                if let call = voice.call, call.isActive {
                    LiveVoiceCallBar(session: call, faces: voice.channel?.faces ?? [])
                } else if voice.microphone == .undetermined {
                    Button("Allow microphone for CarPlay calls") {
                        requesting = true
                        Task { @MainActor in
                            let granted = await AVAudioApplication.requestRecordPermission()
                            voice.refreshMicrophone(granted: granted)
                            requesting = false
                        }
                    }.disabled(requesting).buttonStyle(.bordered).padding(6)
                } else if voice.microphone == .denied {
                    Text("Allow microphone access for Nuphos in Settings to start a voice call.")
                        .font(.callout).padding(6)
                }
            }
        }
        .onChange(of: phase) { _, next in
            if next == .active { voice.refreshMicrophone() }
            if next == .background { voice.finish(.phoneBackground) }
        }
    }
}
#endif
