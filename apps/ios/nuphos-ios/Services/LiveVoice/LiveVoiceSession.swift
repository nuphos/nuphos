import AVFoundation
import os
import Foundation
import Observation

/// Backend endpoints for live voice calls (#7168, #7249).
protocol LiveVoiceAPIClient {
    func startCall(sessionId: String) async throws -> LiveVoiceGrant
    func renewCall(callId: String) async throws -> LiveVoiceGrant
    func endCall(callId: String, usage: [String: Double]?) async
}

struct LiveVoiceAPI: LiveVoiceAPIClient {
    let token: String
    let teamId: String

    static func usage(token: String, teamId: String) async throws -> LiveVoiceUsage {
        let request = makeRequest(token: token, teamId: teamId, path: "voice-usage", method: "GET")
        let (data, response) = try await TeamTextTransport.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            throw LiveVoiceProtocol.parseError(data: data, statusCode: status)
        }
        return try JSONDecoder().decode(LiveVoiceUsage.self, from: data)
    }

    func startCall(sessionId: String) async throws -> LiveVoiceGrant {
        var request = Self.makeRequest(token: token, teamId: teamId, path: "voice-calls", method: "POST")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["sessionId": sessionId])
        let (data, response) = try await TeamTextTransport.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 || status == 201 else {
            throw LiveVoiceProtocol.parseError(data: data, statusCode: status)
        }
        return try JSONDecoder().decode(LiveVoiceGrant.self, from: data)
    }

    func renewCall(callId: String) async throws -> LiveVoiceGrant {
        let request = Self.makeRequest(token: token, teamId: teamId, path: "voice-calls/\(callId)/renew", method: "POST")
        let (data, response) = try await TeamTextTransport.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 || status == 201 else {
            throw LiveVoiceProtocol.parseError(data: data, statusCode: status)
        }
        return try JSONDecoder().decode(LiveVoiceGrant.self, from: data)
    }

    func endCall(callId: String, usage: [String: Double]?) async {
        var request = Self.makeRequest(token: token, teamId: teamId, path: "voice-calls/\(callId)/end", method: "POST")
        // A call can always be ended.
        request.setValue(nil, forHTTPHeaderField: "x-nuphos-ai-consent-version")
        request.timeoutInterval = 10
        if let usage, !usage.isEmpty {
            request.httpBody = try? JSONSerialization.data(withJSONObject: ["usage": usage])
        } else {
            request.httpBody = Data("{}".utf8)
        }
        _ = try? await URLSession.shared.data(for: request)
    }

    private static func makeRequest(token: String, teamId: String, path: String, method: String) -> URLRequest {
        var request = URLRequest(url: NuphosAPI.baseURL(for: token).appending(path: "teams/\(teamId)/\(path)"))
        request.httpMethod = method
        request.timeoutInterval = 20
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        request.setValue(
            "nuphos-ios/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0")",
            forHTTPHeaderField: "x-atlas-client"
        )
        request.setValue(AccountAPI.aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
        if method != "GET" {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
        }
        return request
    }
}

/// One live WebSocket connection to Gemini Live.
protocol LiveVoiceSocketConnection: AnyObject {
    func send(text: String)
    func close()
}

protocol LiveVoiceTransport {
    func open(
        url: URL,
        onOpen: @escaping @MainActor @Sendable () -> Void,
        onMessage: @escaping @MainActor @Sendable (Data) -> Void,
        onClose: @escaping @MainActor @Sendable (Error?) -> Void
    ) -> LiveVoiceSocketConnection
}

/// Native `URLSessionWebSocketTask` transport.
final class URLSessionLiveVoiceTransport: LiveVoiceTransport {
    private nonisolated final class Connection: NSObject, LiveVoiceSocketConnection, URLSessionWebSocketDelegate, @unchecked Sendable {
        private struct State {
            var session: URLSession?
            var task: URLSessionWebSocketTask?
            var closed = false
        }

        private let state = OSAllocatedUnfairLock(initialState: State())
        private let onOpen: @MainActor @Sendable () -> Void
        private let onMessage: @MainActor @Sendable (Data) -> Void
        private let onClose: @MainActor @Sendable (Error?) -> Void

        init(
            url: URL,
            onOpen: @escaping @MainActor @Sendable () -> Void,
            onMessage: @escaping @MainActor @Sendable (Data) -> Void,
            onClose: @escaping @MainActor @Sendable (Error?) -> Void
        ) {
            self.onOpen = onOpen
            self.onMessage = onMessage
            self.onClose = onClose
            super.init()
            let config = URLSessionConfiguration.ephemeral
            config.waitsForConnectivity = false
            let urlSession = URLSession(configuration: config, delegate: self, delegateQueue: nil)
            let wsTask = urlSession.webSocketTask(with: url)
            state.withLock {
                $0.session = urlSession
                $0.task = wsTask
            }
            wsTask.resume()
            receiveNext()
        }

        func send(text: String) {
            let wsTask = state.withLock { $0.closed ? nil : $0.task }
            wsTask?.send(.string(text)) { _ in }
        }

        func close() {
            let (wsTask, urlSession) = state.withLock { s -> (URLSessionWebSocketTask?, URLSession?) in
                guard !s.closed else { return (nil, nil) }
                s.closed = true
                let t = s.task
                let u = s.session
                s.task = nil
                s.session = nil
                return (t, u)
            }
            wsTask?.cancel(with: .normalClosure, reason: nil)
            urlSession?.invalidateAndCancel()
        }

        private func receiveNext() {
            let wsTask = state.withLock { $0.closed ? nil : $0.task }
            wsTask?.receive { [weak self] result in
                guard let self else { return }
                switch result {
                case .success(let message):
                    let data: Data
                    switch message {
                    case .data(let raw): data = raw
                    case .string(let text): data = Data(text.utf8)
                    @unknown default: data = Data()
                    }
                    if !data.isEmpty {
                        let callback = self.onMessage
                        Task { @MainActor in callback(data) }
                    }
                    self.receiveNext()
                case .failure(let error):
                    self.notifyClosed(error)
                }
            }
        }

        private func notifyClosed(_ error: Error?) {
            let (shouldNotify, urlSession) = state.withLock { s -> (Bool, URLSession?) in
                guard !s.closed else { return (false, nil) }
                s.closed = true
                let u = s.session
                s.task = nil
                s.session = nil
                return (true, u)
            }
            urlSession?.invalidateAndCancel()
            guard shouldNotify else { return }
            let callback = onClose
            Task { @MainActor in callback(error) }
        }

        func urlSession(
            _ session: URLSession,
            webSocketTask: URLSessionWebSocketTask,
            didOpenWithProtocol protocol: String?
        ) {
            let callback = onOpen
            Task { @MainActor in callback() }
        }

        func urlSession(
            _ session: URLSession,
            webSocketTask: URLSessionWebSocketTask,
            didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
            reason: Data?
        ) {
            Logger(subsystem: "ai.nuphos.ios", category: "live-voice").error(
                "socket closed: \(LiveVoiceProtocol.closeSummary(code: closeCode.rawValue, reason: reason), privacy: .public)"
            )
            notifyClosed(nil)
        }

        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            didCompleteWithError error: Error?
        ) {
            if error != nil { notifyClosed(error) }
        }
    }

    func open(
        url: URL,
        onOpen: @escaping @MainActor @Sendable () -> Void,
        onMessage: @escaping @MainActor @Sendable (Data) -> Void,
        onClose: @escaping @MainActor @Sendable (Error?) -> Void
    ) -> LiveVoiceSocketConnection {
        #if DEBUG
        if PreviewIsolation.isActive, url.host?.lowercased() == "preview.invalid" {
            return PreviewLiveVoiceConnection(url: url, onOpen: onOpen, onMessage: onMessage, onClose: onClose)
        }
        #endif
        return Connection(url: url, onOpen: onOpen, onMessage: onMessage, onClose: onClose)
    }
}

/// Connects a `ChannelSession` and `AgentStore` to `ChannelAskNuphosBridge`.
final class ChannelSessionLiveVoiceLink: LiveVoiceChannelLink {
    let botId: String
    private weak var channel: ChannelSession?
    private weak var store: AgentStore?

    init(channel: ChannelSession, store: AgentStore, botId: String) {
        self.channel = channel
        self.store = store
        self.botId = botId
    }

    func postMessage(id: String, text: String) async throws {
        guard let channel else { return }
        try await channel.postSpokenMessage(id: id, text: text)
    }

    func readPosts() async throws -> [ChannelPost] {
        guard let channel else { return [] }
        await channel.refresh(force: true)
        return channel.stored
    }

    func readOpenQuestions() async throws -> [LiveVoiceOpenQuestion] {
        guard let channel, channel.questionsBotId != nil else { return [] }
        await channel.refreshQuestions()
        return channel.questions.list.map(LiveVoiceOpenQuestion.init)
    }

    func isBotWorking() async -> Bool {
        guard let channel, let store else { return false }
        guard let observation = store.observations.value(team: channel.teamId, session: botId) else { return false }
        return observation.typing(in: channel.channelId) && !observation.holdsRequest
    }

    func isBotOffline() async -> Bool {
        guard let channel else { return false }
        return channel.agents.first(where: { $0.sessionId == botId })?.presence?.state == "offline"
    }
}

/// Manages one live voice call in a 1:1 Bot chat: permission + backend token lease +
/// Gemini Live WebSocket + native AVAudioEngine + `ask_nuphos` channel bridge.
@Observable
final class LiveVoiceSession {
    enum EndReason: Equatable, Sendable {
        case user
        case minutes
        case limit
        case subscriptionRequired
        case microphoneDenied
        case botUnavailable
        case failed(String)
    }

    enum Phase: Equatable, Sendable {
        case connecting
        case listening
        case thinking
        case speaking
        case reconnecting
        case ended(EndReason)
    }

    private static let maxDrops = 2

    let channelId: String
    let botName: String
    /// Post ids already visible when the call started; newer posts wait until the call ends.
    let baselinePostIds: Set<String>

    private(set) var phase: Phase = .connecting
    private(set) var isMuted = false
    private(set) var startedAt: Date?
    private(set) var activeRequestText: String?

    /// Separates pre-call history from messages added during an active live voice call.
    /// Call-period posts stay hidden until the call ends; earlier pages before the baseline stay visible.
    static func partitionPosts(
        _ posts: [ChannelPost],
        baselineIds: Set<String>,
        callActive: Bool
    ) -> (visible: [ChannelPost], deferredCount: Int) {
        guard callActive else { return (posts, 0) }
        guard !baselineIds.isEmpty else { return ([], posts.count) }
        guard let lastBaselineIndex = posts.lastIndex(where: { baselineIds.contains($0.id) }) else {
            return ([], posts.count)
        }
        let deferredCount = posts.count - (lastBaselineIndex + 1)
        guard deferredCount > 0 else { return (posts, 0) }
        return (Array(posts[...lastBaselineIndex]), deferredCount)
    }

    var isActive: Bool {
        if case .ended = phase { return false }
        return true
    }

    @ObservationIgnored private let api: LiveVoiceAPIClient
    @ObservationIgnored private let transport: LiveVoiceTransport
    @ObservationIgnored private let audioFactory: (LiveVoiceGrant) -> LiveVoiceAudioController
    @ObservationIgnored private let requestMicPermission: () async -> Bool
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private let link: LiveVoiceChannelLink

    @ObservationIgnored private var audio: LiveVoiceAudioController?
    @ObservationIgnored private var bridge: ChannelAskNuphosBridge?
    @ObservationIgnored private var socket: LiveVoiceSocketConnection?
    @ObservationIgnored private var socketGeneration = 0
    @ObservationIgnored private var grant: LiveVoiceGrant?
    @ObservationIgnored private var resumptionHandle: String?
    @ObservationIgnored private var renewTask: Task<Void, Never>?
    @ObservationIgnored private var startTask: Task<Void, Never>?

    @ObservationIgnored private var socketLive = false
    @ObservationIgnored private var isPlayingAudio = false
    @ObservationIgnored private var pendingRequests = 0
    @ObservationIgnored private var drops = 0
    @ObservationIgnored private var renewing = false
    @ObservationIgnored private var pendingEnd: EndReason?
    @ObservationIgnored private var reportedEnd = false
    @ObservationIgnored private var outbox: [String] = []
    @ObservationIgnored private var usageTotals: [String: Double] = [:]

    convenience init(
        token: String,
        teamId: String,
        channel: ChannelSession,
        store: AgentStore,
        botId: String,
        fromCar: Bool = false
    ) {
        self.init(
            channelId: channel.channelId,
            botName: channel.title,
            baselinePostIds: Set(channel.posts.map(\.id)),
            api: LiveVoiceAPI(token: token, teamId: teamId),
            link: ChannelSessionLiveVoiceLink(channel: channel, store: store, botId: botId),
            transport: URLSessionLiveVoiceTransport(),
            audioFactory: { grant in
                #if DEBUG
                if PreviewIsolation.isActive,
                   URL(string: grant.websocketUrl)?.host?.lowercased() == "preview.invalid" {
                    return PreviewLiveVoiceAudio()
                }
                #endif
                return LiveVoiceAudioEngine(fromCar: fromCar)
            },
            requestMicPermission: {
                #if DEBUG
                if PreviewIsolation.isActive,
                   NuphosAPI.baseURL(for: token).host == PreviewIsolation.apiBase.host {
                    return true
                }
                #endif
                return await AVAudioApplication.requestRecordPermission()
            },
            ownsDeviceAudio: true
        )
    }

    init(
        channelId: String,
        botName: String,
        baselinePostIds: Set<String> = [],
        api: LiveVoiceAPIClient,
        link: LiveVoiceChannelLink,
        transport: LiveVoiceTransport = URLSessionLiveVoiceTransport(),
        audioFactory: @escaping (LiveVoiceGrant) -> LiveVoiceAudioController = { _ in LiveVoiceAudioEngine() },
        requestMicPermission: @escaping () async -> Bool = { await AVAudioApplication.requestRecordPermission() },
        now: @escaping () -> Date = { .now },
        ownsDeviceAudio: Bool = false
    ) {
        self.ownsDeviceAudio = ownsDeviceAudio
        self.channelId = channelId
        self.botName = botName
        self.baselinePostIds = baselinePostIds
        self.api = api
        self.link = link
        self.transport = transport
        self.audioFactory = audioFactory
        self.requestMicPermission = requestMicPermission
        self.now = now
    }

    // The two scenes share one system microphone. Never steal another live call.
    private let ownsDeviceAudio: Bool
    private(set) static weak var currentCall: LiveVoiceSession?

    static var deviceCallActive: Bool { currentCall?.isActive == true }

    func start(precheckedSubscribed: Bool? = nil) {
        guard startTask == nil, isActive else { return }
        guard !ownsDeviceAudio || !Self.deviceCallActive else {
            end(reason: .failed(String(localized: "A voice call is already in progress.")))
            return
        }
        if ownsDeviceAudio {
            guard !VoiceDictation.isRecording else {
                end(reason: .failed(String(localized: "Finish voice input")))
                return
            }
            Self.currentCall = self
            ReadAloud.shared.stop()
        }
        startTask = Task { [weak self] in
            guard let self else { return }
            if ownsDeviceAudio { await ReadAloud.shared.waitForRelease() }
            guard isActive, !Task.isCancelled else { return }
            await self.runStart(precheckedSubscribed: precheckedSubscribed)
        }
    }

    func toggleMute() {
        guard isActive else { return }
        isMuted.toggle()
        audio?.isMuted = isMuted
    }

    func notifyChannelChanged() {
        bridge?.notifyChanged()
    }

    func end(reason: EndReason = .user) {
        guard isActive else { return }
        phase = .ended(reason)
        if Self.currentCall === self { Self.currentCall = nil }
        socketLive = false
        isPlayingAudio = false
        activeRequestText = nil

        startTask?.cancel()
        startTask = nil
        renewTask?.cancel()
        renewTask = nil

        bridge?.close()
        bridge = nil

        let currentSocket = socket
        socket = nil
        currentSocket?.close()

        audio?.stop()
        audio = nil

        endOnServerIfNeeded()
    }

    // MARK: - Startup & connection

    private func runStart(precheckedSubscribed: Bool?) async {
        // Never prompt for microphone if we already know the team needs a subscription (#7017).
        if precheckedSubscribed == false {
            end(reason: .subscriptionRequired)
            return
        }

        let granted = await requestMicPermission()
        guard isActive, !Task.isCancelled else { return }
        guard granted else {
            end(reason: .microphoneDenied)
            return
        }

        let firstGrant: LiveVoiceGrant
        do {
            firstGrant = try await api.startCall(sessionId: channelId)
        } catch {
            guard isActive else { return }
            end(reason: endReason(for: error))
            return
        }

        guard isActive, !Task.isCancelled else {
            grant = firstGrant
            endOnServerIfNeeded()
            return
        }

        grant = firstGrant

        let bridge = ChannelAskNuphosBridge(
            link: link,
            onRespond: { [weak self] response in
                self?.sendToolResponse(response)
            },
            onPendingChange: { [weak self] count, latest in
                guard let self else { return }
                self.pendingRequests = count
                self.activeRequestText = count > 0 ? latest : nil
                self.updateLivePhase()
            }
        )
        self.bridge = bridge

        let controller = audioFactory(firstGrant)
        controller.isMuted = isMuted
        do {
            try controller.start(
                onAudio: { [weak self] pcm in
                    Task { @MainActor [weak self] in
                        self?.sendAudioChunk(pcm)
                    }
                },
                onPlaybackChange: { [weak self] playing in
                    guard let self, self.isActive else { return }
                    self.isPlayingAudio = playing
                    self.updateLivePhase()
                },
                onInterrupted: { [weak self] in
                    self?.end(reason: .failed(String(localized: "The call ended because the audio route changed or was interrupted.")))
                }
            )
        } catch {
            end(reason: .failed(error.localizedDescription))
            return
        }
        self.audio = controller

        connect(grant: firstGrant)
    }

    private func connect(grant next: LiveVoiceGrant) {
        guard isActive else { return }
        grant = next

        guard let url = LiveVoiceProtocol.socketURL(for: next) else {
            end(reason: .failed(String(localized: "The voice call couldn't be connected. Try again.")))
            return
        }

        socketLive = false
        socketGeneration &+= 1
        let gen = socketGeneration
        let ws = transport.open(
            url: url,
            onOpen: { [weak self] in
                guard let self, self.isActive, self.socketGeneration == gen else { return }
                self.socket?.send(text: LiveVoiceProtocol.setupMessage(
                    model: next.model,
                    resumptionHandle: self.resumptionHandle
                ))
            },
            onMessage: { [weak self] data in
                guard let self, self.isActive, self.socketGeneration == gen else { return }
                for event in LiveVoiceProtocol.parseEvents(from: data) {
                    self.handle(event)
                }
            },
            onClose: { [weak self] _ in
                guard let self, self.socketGeneration == gen else { return }
                self.socket = nil
                self.socketLive = false
                guard self.isActive else { return }
                self.drops += 1
                if self.drops > Self.maxDrops {
                    self.end(reason: .failed(String(localized: "The voice connection was lost.")))
                } else if let pendingEnd = self.pendingEnd {
                    self.end(reason: pendingEnd)
                } else {
                    self.phase = .reconnecting
                    self.renew()
                }
            }
        )
        socket = ws

        if let expires = LiveVoiceProtocol.parseDate(next.expiresAt) {
            scheduleAt(expires.addingTimeInterval(-LiveVoiceProtocol.renewLeadSeconds)) { [weak self] in
                self?.renew()
            }
        }
    }

    private func handle(_ event: LiveVoiceEvent) {
        switch event {
        case .ready:
            drops = 0
            socketLive = true
            if startedAt == nil { startedAt = now() }
            updateLivePhase()
            if !outbox.isEmpty {
                let queued = outbox
                outbox.removeAll()
                for message in queued { socket?.send(text: message) }
            }
        case .audio(let pcm):
            audio?.enqueueOutput(pcm24kInt16: pcm)
        case .interrupted:
            audio?.clearOutput()
        case .toolCall(let calls):
            bridge?.ask(calls)
        case .toolCancel(let ids):
            bridge?.cancel(ids)
        case .resumable(let handle):
            resumptionHandle = handle
        case .goAway:
            renew()
        case .usage(let map):
            for (k, v) in map {
                usageTotals[k, default: 0] += v
            }
        }
    }

    private func sendAudioChunk(_ pcm: Data) {
        guard isActive, socketLive, !isMuted else { return }
        socket?.send(text: LiveVoiceProtocol.audioMessage(pcmData: pcm))
    }

    private func sendToolResponse(_ response: LiveVoiceFunctionResponse) {
        guard isActive else { return }
        let frame = LiveVoiceProtocol.toolResponseMessage([response])
        if socketLive, let socket {
            socket.send(text: frame)
        } else {
            outbox.append(frame)
        }
    }

    private func renew() {
        guard isActive, !renewing, pendingEnd == nil, let current = grant else { return }
        renewing = true
        Task { [weak self] in
            guard let self else { return }
            do {
                let next = try await self.api.renewCall(callId: current.callId)
                self.renewing = false
                guard self.isActive else { return }
                if let nextDate = LiveVoiceProtocol.parseDate(next.expiresAt),
                   let currentDate = LiveVoiceProtocol.parseDate(current.expiresAt),
                   nextDate <= currentDate {
                    self.runOut(reason: .limit)
                    return
                }
                let old = self.socket
                self.socket = nil
                self.socketLive = false
                old?.close()
                self.phase = .reconnecting
                self.connect(grant: next)
            } catch {
                self.renewing = false
                guard self.isActive else { return }
                self.runOut(reason: self.endReason(for: error))
            }
        }
    }

    /// No more time can be granted: keep the current token open until it expires, then end cleanly.
    private func runOut(reason: EndReason) {
        pendingEnd = reason
        if socket != nil, let grant, let expires = LiveVoiceProtocol.parseDate(grant.expiresAt) {
            scheduleAt(expires) { [weak self] in
                self?.end(reason: reason)
            }
        } else {
            end(reason: reason)
        }
    }

    private func scheduleAt(_ date: Date, action: @escaping @MainActor () -> Void) {
        renewTask?.cancel()
        let delay = max(0, date.timeIntervalSince(now()))
        renewTask = Task {
            if delay > 0 {
                try? await Task.sleep(for: .seconds(delay))
            }
            guard !Task.isCancelled else { return }
            action()
        }
    }

    private func updateLivePhase() {
        guard isActive, socketLive else { return }
        if isPlayingAudio {
            phase = .speaking
        } else if pendingRequests > 0 {
            phase = .thinking
        } else {
            phase = .listening
        }
    }

    private func endOnServerIfNeeded() {
        guard !reportedEnd, let callId = grant?.callId else { return }
        reportedEnd = true
        let api = self.api
        let usage = self.usageTotals.isEmpty ? nil : self.usageTotals
        Task {
            await api.endCall(callId: callId, usage: usage)
        }
    }

    private func endReason(for error: Error) -> EndReason {
        if let apiError = error as? LiveVoiceAPIError {
            if apiError.isSubscriptionRequired { return .subscriptionRequired }
            if apiError.isMinutesExhausted { return .minutes }
            if apiError.isCallTooLong { return .limit }
            if apiError.isBotUnavailable { return .botUnavailable }
            return .failed(apiError.message)
        }
        return .failed(error.localizedDescription)
    }
}

#if DEBUG
/// Deterministic offline audio controller used only under `PreviewIsolation` fixtures.
private final class PreviewLiveVoiceAudio: LiveVoiceAudioController {
    var isMuted = false
    private var onPlaybackChange: (@MainActor (Bool) -> Void)?
    private var speakingTask: Task<Void, Never>?

    func start(
        onAudio: @escaping @Sendable (Data) -> Void,
        onPlaybackChange: @escaping @MainActor (Bool) -> Void,
        onInterrupted: @escaping @MainActor () -> Void
    ) throws {
        self.onPlaybackChange = onPlaybackChange
    }

    func enqueueOutput(pcm24kInt16: Data) {
        speakingTask?.cancel()
        onPlaybackChange?(true)
        speakingTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard !Task.isCancelled else { return }
            self?.onPlaybackChange?(false)
        }
    }

    func clearOutput() {
        speakingTask?.cancel()
        onPlaybackChange?(false)
    }

    func stop() {
        speakingTask?.cancel()
        onPlaybackChange?(false)
    }
}

/// Deterministic offline Gemini Live socket used only under `PreviewIsolation` fixtures.
private final class PreviewLiveVoiceConnection: LiveVoiceSocketConnection {
    private let demo: String?
    private let onMessage: @MainActor (Data) -> Void
    private var closed = false
    private var demoTask: Task<Void, Never>?

    init(
        url: URL,
        onOpen: @escaping @MainActor @Sendable () -> Void,
        onMessage: @escaping @MainActor @Sendable (Data) -> Void,
        onClose: @escaping @MainActor @Sendable (Error?) -> Void
    ) {
        self.demo = URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "demo" })?.value
        self.onMessage = onMessage
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(80))
            guard let self, !self.closed else { return }
            onOpen()
        }
    }

    func send(text: String) {
        guard !closed, let json = JSONValue.parse(text) else { return }
        if json["setup"] != nil {
            onMessage(Data(#"{"setupComplete":{}}"#.utf8))
            triggerDemoIfRequested()
        }
    }

    func close() {
        closed = true
        demoTask?.cancel()
        demoTask = nil
    }

    private func triggerDemoIfRequested() {
        guard let demo else { return }
        demoTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(120))
            guard let self, !self.closed else { return }
            switch demo {
            case "speaking":
                let silence = Data(count: 960).base64EncodedString()
                let frame = #"{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"\#(silence)"}}]}}}"#
                self.onMessage(Data(frame.utf8))
            case "thinking":
                let frame = #"{"toolCall":{"functionCalls":[{"id":"demo-call-1","name":"ask_nuphos","args":{"request":"Check the weekend itinerary"}}]}}"#
                self.onMessage(Data(frame.utf8))
            case "speaking-reply":
                let toolFrame = #"{"toolCall":{"functionCalls":[{"id":"demo-call-2","name":"ask_nuphos","args":{"request":"What should we pack for Saturday's hike?"}}]}}"#
                self.onMessage(Data(toolFrame.utf8))
                try? await Task.sleep(for: .milliseconds(350))
                guard !self.closed else { return }
                let silence = Data(count: 960).base64EncodedString()
                let audioFrame = #"{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"\#(silence)"}}]}}}"#
                self.onMessage(Data(audioFrame.utf8))
            default:
                break
            }
        }
    }
}
#endif
