import AVFoundation
#if os(iOS)
import UIKit
#endif
import Foundation
import Testing
@testable import nuphos_ios

@Suite(.serialized)
struct LiveVoiceTests {
    #if os(iOS) && DEBUG && !targetEnvironment(macCatalyst)
    @MainActor private static func deviceCall() async throws
        -> (LiveVoiceSession, MockVoiceAPI, MockAudio, MockConnection) {
        let api = MockVoiceAPI()
        api.startGrants = [
            LiveVoiceGrant(callId: "test", token: "testing", websocketUrl: "wss://live.test/ws",
                           model: "models/gemini-live", expiresAt: "2099-01-01T00:05:00.000Z", remainingSeconds: 600)
        ]
        let transport = MockTransport()
        let audio = MockAudio()
        let session = LiveVoiceSession(channelId: "chat", botName: "Voice", api: api,
            link: MockChannelLink(botId: "b"), transport: transport, audioFactory: { _ in audio },
            requestMicPermission: { true }, ownsDeviceAudio: true)
        session.start(precheckedSubscribed: true)
        for _ in 0..<100 where transport.connections.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        let socket = try #require(transport.connections.first)
        socket.triggerOpen()
        socket.triggerMessage(#"{"setupComplete":{}}"#)
        try #require(session.startedAt != nil)
        return (session, api, audio, socket)
    }

    @MainActor static func connectedCarSession() async throws -> LiveVoiceSession {
        let (session, _, _, _) = try await deviceCall()
        return session
    }

    @Test @MainActor func deviceAudioBelongsToOneCallAtATime() async throws {
        let (first, _, audio, socket) = try await Self.deviceCall()
        defer { first.end() }
        let second = LiveVoiceSession(channelId: "second", botName: "Voice", api: MockVoiceAPI(),
            link: MockChannelLink(botId: "b"), transport: MockTransport(), audioFactory: { _ in MockAudio() },
            requestMicPermission: { Issue.record("A refused call must not request recording"); return false },
            ownsDeviceAudio: true)
        second.start(precheckedSubscribed: true)
        #expect(second.phase == .ended(.failed(String(localized: "A voice call is already in progress."))))
        #expect(LiveVoiceSession.currentCall === first)
        #expect(first.isActive && !audio.stopped && !socket.closed)
        first.end()
        #expect(LiveVoiceSession.currentCall == nil && audio.stopped && socket.closed)
        let next = try await Self.connectedCarSession()
        defer { next.end() }
        #expect(next.isActive && LiveVoiceSession.currentCall === next)
    }

    @Test @MainActor func dictationCannotInterruptDeviceCall() async throws {
        let (call, _, audio, socket) = try await Self.deviceCall()
        defer { call.end() }
        let input = VoiceInput()
        input.start(token: "unused", teamId: "test")
        #expect(input.dictation == nil && input.failure == String(localized: "A voice call is already in progress."))
        let take = VoiceDictation()
        do {
            try await take.start()
            Issue.record("Dictation started during a device call")
        } catch VoiceDictation.Failure.callActive {}
        take.cancel()
        #expect(!VoiceDictation.isRecording)
        #expect(LiveVoiceSession.currentCall === call && !audio.stopped && !socket.closed)
    }

    @Test @MainActor func readAloudCannotInterruptDeviceCall() async throws {
        let (call, _, audio, socket) = try await Self.deviceCall()
        defer { call.end() }
        let reader = ReadAloud.shared
        let text = String(localized: "A voice call is already in progress.")
        defer { reader.clearNotice(text, in: "blocked") }
        reader.read("Hello", messageId: "msg", sessionId: "blocked")
        #expect(reader.notice(in: "blocked") == text)
        #expect(reader.state == .idle && reader.messageId == nil)
        reader.stop()
        #expect(LiveVoiceSession.currentCall === call && !audio.stopped && !socket.closed)
    }

    @Test @MainActor func carAudioRequiresBothDirections() {
        #expect(LiveVoiceAudioEngine.hasCarRoute(inputs: [.carAudio], outputs: [.carAudio]))
        #expect(!LiveVoiceAudioEngine.hasCarRoute(inputs: [.builtInMic], outputs: [.carAudio]))
        #expect(!LiveVoiceAudioEngine.hasCarRoute(inputs: [.carAudio], outputs: [.builtInSpeaker]))
        #expect(!LiveVoiceAudioEngine.hasCarRoute(inputs: [], outputs: []))
    }

    @Test(arguments: [false, true]) @MainActor func carPlayKeepsAudioUntilDisconnect(revoked: Bool) async throws {
        let (session, api, audio, socket) = try await Self.deviceCall()
        defer { session.end() }
        var flow = CarVoiceFlow()
        let connection = UUID()
        let scope = CarVoiceFlow.Scope(user: "u", team: "t", generation: 1, connection: connection)
        let target = CarVoiceFlow.Target(bot: "b", name: "Voice", avatar: nil, background: nil, pinned: true)
        _ = flow.begin(scope: scope, target: target, choices: [target])
        let suite = "car-history-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let history = CarVoiceHistory(defaults: defaults)
        let car = CarVoiceConnection(connectedCall: session, activeFlow: flow, history: history)
        car.finish(.phoneBackground)
        #expect(car.call === session && audio.started && !audio.stopped)
        car.call?.toggleMute()
        car.finish(.carBackground)
        #expect(session.isActive && !socket.closed && audio.isMuted)
        car.disconnect(UUID())
        #expect(car.call === session)
        car.call?.toggleMute()
        #expect(!audio.isMuted)
        if revoked { car.consentRequired() }
        else { car.disconnect(connection) }
        #expect(audio.stopped && car.call == nil)
        car.disconnect(connection)
        #expect(audio.stopped && socket.closed && !session.isActive)
        #expect(car.call == nil && car.flow.current == nil)
        for _ in 0..<100 where api.endCalls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        #expect(api.endCalls.count == 1)
        if revoked { return }
        #expect(history.rows(scope, targets: [target]).count == 1)
        #expect(history.rows(scope, targets: [target]).first?.connectedAt == session.startedAt)
    }

    @Test @MainActor func carPlayAudioDoesNotPreventScreenLock() async throws {
        let previous = UIApplication.shared.isIdleTimerDisabled
        defer { UIApplication.shared.isIdleTimerDisabled = previous }
        UIApplication.shared.isIdleTimerDisabled = false
        let preference = AVAudioSession.sharedInstance().prefersInterruptionOnRouteDisconnect
        let audio = LiveVoiceAudioEngine(engine: try manualRenderingEngine(), fromCar: true)
        try audio.start(onAudio: { _ in }, onPlaybackChange: { _ in }, onInterrupted: {})
        defer { audio.stop() }
        #expect(UIApplication.shared.isIdleTimerDisabled == false)
        #expect(AVAudioSession.sharedInstance().category == .playAndRecord)
        #expect(AVAudioSession.sharedInstance().mode == .default)
        let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]
        if CarVoiceBootstrap.enabled { #expect(modes?.contains("audio") == true) }
        #expect(AVAudioSession.sharedInstance().prefersInterruptionOnRouteDisconnect)
        audio.stop()
        #expect(AVAudioSession.sharedInstance().prefersInterruptionOnRouteDisconnect == preference)
    }



    #endif

    // MARK: - Protocol framing & parsing

    @Test func socketURLAppendsEncodedToken() {
        let grant = LiveVoiceGrant(
            callId: "call-1",
            token: "auth_tokens/abc+123==",
            websocketUrl: "wss://example.com/ws/live",
            model: "models/gemini-2.5-flash",
            expiresAt: "2026-12-16T12:05:00.000Z",
            remainingSeconds: 600
        )
        let url = LiveVoiceProtocol.socketURL(for: grant)
        #expect(url?.scheme == "wss")
        let components = url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
        #expect(components?.queryItems?.first(where: { $0.name == "access_token" })?.value == "auth_tokens/abc+123==")
    }

    @Test func closeSummaryNamesCodeAndReason() {
        let summary = LiveVoiceProtocol.closeSummary(code: 1008, reason: Data("model not found".utf8))
        #expect(summary == "code 1008, reason model not found")
        #expect(LiveVoiceProtocol.closeSummary(code: 1000, reason: nil) == "code 1000, reason ")
    }

    @Test func setupAudioAndToolResponseFrames() throws {
        let setup = LiveVoiceProtocol.setupMessage(model: "models/gemini-live", resumptionHandle: "h-42")
        let setupJSON = try #require(JSONValue.parse(setup))
        #expect(setupJSON["setup"]?["model"]?.stringValue == "models/gemini-live")
        #expect(setupJSON["setup"]?["sessionResumption"]?["handle"]?.stringValue == "h-42")

        let pcm = Data([0x01, 0x02, 0x03, 0x04])
        let audio = LiveVoiceProtocol.audioMessage(pcmData: pcm)
        let audioJSON = try #require(JSONValue.parse(audio))
        #expect(audioJSON["realtimeInput"]?["audio"]?["mimeType"]?.stringValue == "audio/pcm;rate=16000")
        #expect(audioJSON["realtimeInput"]?["audio"]?["data"]?.stringValue == pcm.base64EncodedString())

        let toolFrame = LiveVoiceProtocol.toolResponseMessage([
            LiveVoiceFunctionResponse(
                id: "fc-1",
                name: "ask_nuphos",
                response: ["needs_input": .string("Proceed?")],
                scheduling: "WHEN_IDLE",
                willContinue: true
            )
        ])
        let toolJSON = try #require(JSONValue.parse(toolFrame))
        let first = try #require(toolJSON["toolResponse"]?["functionResponses"]?[0])
        #expect(first["id"]?.stringValue == "fc-1")
        #expect(first["scheduling"]?.stringValue == "WHEN_IDLE")
        #expect(first["willContinue"]?.boolValue == true)
        #expect(first["response"]?["needs_input"]?.stringValue == "Proceed?")
    }

    @Test func parsesServerEventsAndIgnoresMalformedFrames() {
        #expect(LiveVoiceProtocol.parseEvents(from: "not-json").isEmpty)

        let audioBytes = Data([0x10, 0x20, 0x30, 0x40])
        let payload = """
        {
          "setupComplete": {},
          "serverContent": {
            "inputTranscription": {"text": "Check deploys"},
            "modelTurn": {"parts": [
              {"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": "\(audioBytes.base64EncodedString())"}},
              {"inlineData": {"mimeType": "image/png", "data": "AAAA"}}
            ]},
            "outputTranscription": {"text": "Checking now"},
            "interrupted": true,
            "turnComplete": true
          },
          "toolCall": {"functionCalls": [{"id": "c1", "name": "ask_nuphos", "args": {"request": "Check deploys"}}]},
          "toolCallCancellation": {"ids": ["c0"]},
          "sessionResumptionUpdate": {"resumable": true, "newHandle": "resume-99"},
          "goAway": {},
          "usageMetadata": {"totalTokenCount": 120, "note": "ignored"}
        }
        """
        let events = LiveVoiceProtocol.parseEvents(from: payload)
        #expect(events.contains(.ready))
        #expect(events.contains(.audio(audioBytes)))
        #expect(events.contains(.interrupted))
        #expect(events.contains(.toolCall([LiveVoiceFunctionCall(id: "c1", name: "ask_nuphos", args: ["request": .string("Check deploys")])])))
        #expect(events.contains(.toolCancel(["c0"])))
        #expect(events.contains(.resumable("resume-99")))
        #expect(events.contains(.goAway))
        #expect(events.contains(.usage(["totalTokenCount": 120])))
    }

    @Test func spokenTextStripsMarkdownAndTruncatesAtSentence() {
        let md = """
        # Summary
        - Everything is **green**.
        ```swift
        print("secret")
        ```
        | col | val |
        | --- | --- |
        See [details](https://example.com) ![img](https://example.com/a.png)
        """
        let spoken = LiveVoiceProtocol.spokenText(from: md)
        #expect(spoken.contains("Summary"))
        #expect(spoken.contains("Everything is green"))
        #expect(spoken.contains("(code in the chat)"))
        #expect(!spoken.contains("print"))
        #expect(!spoken.contains("https://example.com"))
        #expect(!spoken.contains("---"))

        let longText = "First sentence is here. Second sentence is also here. Third sentence keeps going for a while."
        let clipped = LiveVoiceProtocol.spokenText(from: longText, limit: 60)
        #expect(clipped == "First sentence is here. Second sentence is also here. …")
    }

    @Test func parsesBackendVoiceErrors() {
        func parse(_ code: String, status: Int) -> LiveVoiceAPIError {
            LiveVoiceProtocol.parseError(
                data: Data(#"{"error":{"code":"\#(code)","message":"msg"}}"#.utf8),
                statusCode: status
            )
        }
        #expect(parse("subscription_required", status: 402).isSubscriptionRequired)
        #expect(parse("voice_minutes_exhausted", status: 402).isMinutesExhausted)
        #expect(parse("voice_call_too_long", status: 409).isCallTooLong)
        #expect(parse("bot_unavailable", status: 403).isBotUnavailable)

    }

    // MARK: - Channel ask_nuphos bridge

    @Test func bridgePostsWaitsForTurnEndAndSpeaksLastReply() async throws {
        let link = MockChannelLink(botId: "bot-1")
        link.working = true
        var responses: [LiveVoiceFunctionResponse] = []
        var pendingCounts: [Int] = []
        let bridge = ChannelAskNuphosBridge(
            link: link,
            onRespond: { responses.append($0) },
            onPendingChange: { count, _ in pendingCounts.append(count) },
            newId: { "msg-1" },
            pollInterval: .seconds(60)
        )

        bridge.ask([LiveVoiceFunctionCall(id: "c1", name: "ask_nuphos", args: ["request": .string("Check status")])])
        await link.waitForFirstCheck()

        #expect(link.posted.count == 1 && link.posted[0].0 == "msg-1" && link.posted[0].1 == "Check status")
        // Interim post while Bot is still working must not settle the call early.
        link.posts.append(ChannelPost(id: "b1", senderId: "bot-1", isAgent: true, name: "Bot", text: "On it…", sentAt: .now))
        await bridge.check()
        #expect(responses.isEmpty)

        // Ignore unrelated quote reply to another message.
        link.posts.append(ChannelPost(
            id: "b2", senderId: "bot-1", isAgent: true, name: "Bot",
            text: "Unrelated reply", sentAt: .now,
            replyTo: ChannelReply(id: "other-msg", authorName: "Someone", text: "Other")
        ))
        // Final Bot post after turn finishes.
        link.posts.append(ChannelPost(id: "b3", senderId: "bot-1", isAgent: true, name: "Bot", text: "All services are healthy.", sentAt: .now))
        link.working = false
        await bridge.check()

        try #require(responses.count == 1)
        #expect(responses[0].id == "c1")
        #expect(responses[0].scheduling == "WHEN_IDLE")
        #expect(responses[0].willContinue == nil)
        #expect(responses[0].response["result"]?.stringValue == "All services are healthy.")
        #expect(responses[0].response["details"]?.stringValue == ChannelAskNuphosBridge.inChatNote)
        #expect(pendingCounts.last == 0)
        bridge.close()
    }

    @Test func bridgeReportsNewOpenQuestionsWithoutSettling() async throws {
        let link = MockChannelLink(botId: "bot-1")
        link.openQuestions = [LiveVoiceOpenQuestion(id: "old-q", question: "Old question")]
        var responses: [LiveVoiceFunctionResponse] = []
        let bridge = ChannelAskNuphosBridge(
            link: link,
            onRespond: { responses.append($0) },
            newId: { "msg-1" },
            pollInterval: .seconds(60)
        )

        bridge.ask([LiveVoiceFunctionCall(id: "c1", name: "ask_nuphos", args: ["request": .string("Deploy staging")])])
        await link.waitForFirstCheck()
        #expect(responses.isEmpty)

        link.openQuestions.append(LiveVoiceOpenQuestion(id: "new-q", question: "Deploy now?", options: ["Yes", "No"]))
        await bridge.check()

        try #require(responses.count == 1)
        #expect(responses[0].willContinue == true)
        #expect(responses[0].response["needs_input"]?.stringValue == "Deploy now?")
        #expect(responses[0].response["options"]?.arrayValue?.compactMap(\.stringValue) == ["Yes", "No"])
        bridge.close()
    }

    @Test func bridgeFailsCleanlyWhenBotGoesOfflineAndRejectsUnknownCalls() async throws {
        let link = MockChannelLink(botId: "bot-1")
        var responses: [LiveVoiceFunctionResponse] = []
        let bridge = ChannelAskNuphosBridge(
            link: link,
            onRespond: { responses.append($0) },
            newId: { "msg-1" },
            pollInterval: .seconds(60)
        )

        bridge.ask([LiveVoiceFunctionCall(id: "bad", name: "other_tool", args: [:])])
        #expect(responses.count == 1)
        #expect(responses[0].response["error"]?.stringValue == "Unknown request.")

        bridge.ask([LiveVoiceFunctionCall(id: "c2", name: "ask_nuphos", args: ["request": .string("Ping")])])
        await link.waitForFirstCheck()
        link.offline = true
        await bridge.check()

        try #require(responses.count == 2)
        #expect(responses[1].id == "c2")
        #expect(responses[1].response["error"]?.stringValue?.contains("offline") == true)
        bridge.close()
    }

    // MARK: - Native audio engine

    // iOS stops the engine and posts this when voice processing or a headset changes
    // the hardware format, which happens right after a call starts (#8842).
    @Test @MainActor func audioEngineRestartsAfterAConfigurationChange() async throws {
        let engine = try manualRenderingEngine()
        let audio = LiveVoiceAudioEngine(engine: engine)
        var interruptions = 0
        try audio.start(onAudio: { _ in }, onPlaybackChange: { _ in }, onInterrupted: { interruptions += 1 })
        defer { audio.stop() }

        engine.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
        try await Task.sleep(for: .milliseconds(100))

        #expect(interruptions == 0)
        #expect(engine.isRunning)
    }

    @Test @MainActor func audioEngineStillReportsARealInterruption() async throws {
        let audio = LiveVoiceAudioEngine(engine: try manualRenderingEngine())
        var interruptions = 0
        try audio.start(onAudio: { _ in }, onPlaybackChange: { _ in }, onInterrupted: { interruptions += 1 })
        defer { audio.stop() }

        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
        try await Task.sleep(for: .milliseconds(100))

        #expect(interruptions == 1)
    }

    // 44.1 kHz matches the simulator input format; the engine does not start at 48 kHz.
    @MainActor private func manualRenderingEngine() throws -> AVAudioEngine {
        let engine = AVAudioEngine()
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1))
        try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4096)
        #expect(engine.inputNode.setManualRenderingInputPCMFormat(format) { _ in nil })
        return engine
    }

    // MARK: - Session lifecycle

    @Test func sessionSkipsMicPromptWhenNotSubscribed() async {
        let api = MockVoiceAPI()
        let link = MockChannelLink(botId: "bot-1")
        var askedMic = false
        let session = LiveVoiceSession(
            channelId: "chat-1",
            botName: "Planner",
            api: api,
            link: link,
            transport: MockTransport(),
            audioFactory: { _ in MockAudio() },
            requestMicPermission: { askedMic = true; return true }
        )

        session.start(precheckedSubscribed: false)
        try? await Task.sleep(for: .milliseconds(30))

        #expect(!askedMic)
        #expect(api.startCalls.isEmpty)
        #expect(session.phase == .ended(.subscriptionRequired))
    }

    // MARK: - Deferred transcript partitioning

    @Test func partitionsCallPostsUntilCallEnds() {
        let h0 = ChannelPost(id: "h0", senderId: "u1", isAgent: false, name: "Alex", text: "Earlier page", sentAt: .now)
        let h1 = ChannelPost(id: "h1", senderId: "u1", isAgent: false, name: "Alex", text: "Before call", sentAt: .now)
        let v1 = ChannelPost(id: "v1", senderId: "u1", isAgent: false, name: "Alex", text: "Spoken question", sentAt: .now)
        let v2 = ChannelPost(id: "v2", senderId: "bot-1", isAgent: true, name: "Bot", text: "Spoken answer", sentAt: .now)
        let baseline: Set<String> = ["h1"]

        // Before speaking: pre-call history stays visible with zero deferred count.
        let beforeSpeech = LiveVoiceSession.partitionPosts([h1], baselineIds: baseline, callActive: true)
        #expect(beforeSpeech.visible.map(\.id) == ["h1"])
        #expect(beforeSpeech.deferredCount == 0)

        // During call: spoken posts and Bot replies are held back, while earlier pages remain visible.
        let duringCall = LiveVoiceSession.partitionPosts([h0, h1, v1, v2], baselineIds: baseline, callActive: true)
        #expect(duringCall.visible.map(\.id) == ["h0", "h1"])
        #expect(duringCall.deferredCount == 2)

        // Empty chat before call: all call-period posts stay hidden while active.
        let fromEmpty = LiveVoiceSession.partitionPosts([v1, v2], baselineIds: [], callActive: true)
        #expect(fromEmpty.visible.isEmpty)
        #expect(fromEmpty.deferredCount == 2)

        // Baseline scrolled off tail: all posts in tail stay hidden while active.
        let scrolled = LiveVoiceSession.partitionPosts([v1, v2], baselineIds: ["old-id"], callActive: true)
        #expect(scrolled.visible.isEmpty)
        #expect(scrolled.deferredCount == 2)

        // Call ended: all posts expand immediately.
        let afterCall = LiveVoiceSession.partitionPosts([h0, h1, v1, v2], baselineIds: baseline, callActive: false)
        #expect(afterCall.visible.map(\.id) == ["h0", "h1", "v1", "v2"])
        #expect(afterCall.deferredCount == 0)
    }

    @Test func sessionHandlesMicDeniedWithoutMintingToken() async {
        let api = MockVoiceAPI()
        let link = MockChannelLink(botId: "bot-1")
        let session = LiveVoiceSession(
            channelId: "chat-1",
            botName: "Planner",
            api: api,
            link: link,
            transport: MockTransport(),
            audioFactory: { _ in MockAudio() },
            requestMicPermission: { false }
        )

        session.start(precheckedSubscribed: true)
        try? await Task.sleep(for: .milliseconds(30))

        #expect(api.startCalls.isEmpty)
        #expect(session.phase == .ended(.microphoneDenied))
    }

    @Test func sessionRunsFullLifecycleAndRenewOnGoAway() async {
        let api = MockVoiceAPI()
        api.startGrants = [
            LiveVoiceGrant(
                callId: "call-1",
                token: "tok-1",
                websocketUrl: "wss://live.test/ws",
                model: "models/gemini-live",
                expiresAt: "2099-01-01T00:05:00.000Z",
                remainingSeconds: 600
            )
        ]
        api.renewGrants = [
            LiveVoiceGrant(
                callId: "call-1",
                token: "tok-2",
                websocketUrl: "wss://live.test/ws",
                model: "models/gemini-live",
                expiresAt: "2099-01-01T00:10:00.000Z",
                remainingSeconds: 300
            )
        ]
        let link = MockChannelLink(botId: "bot-1")
        let transport = MockTransport()
        let audio = MockAudio()
        let session = LiveVoiceSession(
            channelId: "chat-1",
            botName: "Planner",
            api: api,
            link: link,
            transport: transport,
            audioFactory: { _ in audio },
            requestMicPermission: { true }
        )

        session.start(precheckedSubscribed: true)
        try? await Task.sleep(for: .milliseconds(40))
        #expect(api.startCalls == ["chat-1"])
        #expect(transport.connections.count == 1)
        #expect(audio.started)

        let firstConn = transport.connections[0]
        firstConn.triggerOpen()
        #expect(firstConn.sentTexts.count == 1)
        #expect(firstConn.sentTexts[0].contains("models/gemini-live"))

        firstConn.triggerMessage(#"{"setupComplete":{},"sessionResumptionUpdate":{"resumable":true,"newHandle":"h-1"}}"#)
        #expect(session.phase == .listening)
        #expect(session.startedAt != nil)

        // Audio output transitions to speaking; interruption clears output back to listening.
        let pcm = Data([0x01, 0x02, 0x03, 0x04]).base64EncodedString()
        firstConn.triggerMessage(#"{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"\#(pcm)"}}]}}}"#)
        #expect(session.phase == .speaking)
        #expect(audio.enqueuedChunks.count == 1)

        firstConn.triggerMessage(#"{"serverContent":{"interrupted":true}}"#)
        #expect(audio.clearCount == 1)
        #expect(session.phase == .listening)

        // Mute suppresses audio frames.
        session.toggleMute()
        #expect(session.isMuted)
        #expect(audio.isMuted)

        // goAway triggers renewal with resumption handle.
        firstConn.triggerMessage(#"{"goAway":{},"usageMetadata":{"totalTokenCount":55}}"#)
        try? await Task.sleep(for: .milliseconds(40))
        #expect(api.renewCalls == ["call-1"])
        #expect(transport.connections.count == 2)
        #expect(firstConn.closed)

        let secondConn = transport.connections[1]
        secondConn.triggerOpen()
        #expect(secondConn.sentTexts.first?.contains("h-1") == true)
        secondConn.triggerMessage(#"{"setupComplete":{}}"#)
        #expect(session.phase == .listening)

        // Ending tears down audio, socket, and reports usage once.
        session.end(reason: .user)
        try? await Task.sleep(for: .milliseconds(40))
        #expect(session.phase == .ended(.user))
        #expect(!session.isActive)
        #expect(audio.stopped)
        #expect(secondConn.closed)
        #expect(api.endCalls.count == 1)
        #expect(api.endCalls[0].callId == "call-1")
        #expect(api.endCalls[0].usage?["totalTokenCount"] == 55)
    }

    @Test func sessionMapsMinutesExhaustedError() async {
        let api = MockVoiceAPI()
        api.startError = LiveVoiceAPIError(code: "voice_minutes_exhausted", message: "Out of minutes", statusCode: 402)
        let session = LiveVoiceSession(
            channelId: "chat-1",
            botName: "Planner",
            api: api,
            link: MockChannelLink(botId: "bot-1"),
            transport: MockTransport(),
            audioFactory: { _ in MockAudio() },
            requestMicPermission: { true }
        )

        session.start(precheckedSubscribed: true)
        try? await Task.sleep(for: .milliseconds(30))
        #expect(session.phase == .ended(.minutes))
    }
    @Test func bridgeCancelDropsRunImmediately() async {
        let link = MockChannelLink(botId: "bot-1")
        link.working = true
        var responses: [LiveVoiceFunctionResponse] = []
        var pendingCounts: [Int] = []
        let bridge = ChannelAskNuphosBridge(
            link: link,
            onRespond: { responses.append($0) },
            onPendingChange: { count, _ in pendingCounts.append(count) },
            newId: { "msg-cancel" },
            pollInterval: .seconds(60)
        )

        bridge.ask([LiveVoiceFunctionCall(id: "c-cancel", name: "ask_nuphos", args: ["request": .string("Wait")])])
        try? await Task.sleep(for: .milliseconds(30))
        #expect(pendingCounts.last == 1)

        bridge.cancel(["c-cancel"])
        #expect(pendingCounts.last == 0)

        link.working = false
        link.posts.append(ChannelPost(id: "b1", senderId: "bot-1", isAgent: true, name: "Bot", text: "Late reply", sentAt: .now))
        await bridge.check()
        #expect(responses.isEmpty)
        bridge.close()
    }

    @Test func sessionEndsWithNoticeOnAudioRouteInterruption() async {
        let api = MockVoiceAPI()
        api.startGrants = [
            LiveVoiceGrant(
                callId: "call-route",
                token: "tok-1",
                websocketUrl: "wss://live.test/ws",
                model: "models/gemini-live",
                expiresAt: "2099-01-01T00:05:00.000Z",
                remainingSeconds: 600
            )
        ]
        let transport = MockTransport()
        let audio = MockAudio()
        let session = LiveVoiceSession(
            channelId: "chat-1",
            botName: "Planner",
            api: api,
            link: MockChannelLink(botId: "bot-1"),
            transport: transport,
            audioFactory: { _ in audio },
            requestMicPermission: { true }
        )

        session.start(precheckedSubscribed: true)
        try? await Task.sleep(for: .milliseconds(40))
        transport.connections[0].triggerOpen()
        transport.connections[0].triggerMessage(#"{"setupComplete":{}}"#)
        #expect(session.phase == .listening)

        audio.triggerInterrupted()
        try? await Task.sleep(for: .milliseconds(40))
        if case .ended(.failed(let message)) = session.phase {
            #expect(!message.isEmpty)
        } else {
            Issue.record("Expected .ended(.failed), got \(session.phase)")
        }
        #expect(audio.stopped)
        #expect(transport.connections[0].closed)
        #expect(api.endCalls.count == 1)
    }
    @Test func realCaptureProcessorResamples48kTo16kOffMainThread() async throws {
        let inputFormat = try #require(AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: 48_000,
            channels: 1,
            interleaved: false
        ))
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: 2400))
        buffer.frameLength = 2400 // 50 ms at 48 kHz -> ~800 samples (1600 bytes) at 16 kHz -> 2 chunks of 640 bytes
        if let channel = buffer.floatChannelData?[0] {
            for i in 0..<2400 {
                channel[i] = sinf(2 * .pi * 440 * Float(i) / 48_000) * 0.5
            }
        }

        let box = LockedChunks()
        let processor = LiveVoiceCaptureProcessor(inputFormat: inputFormat, initialMuted: false) { chunk in
            box.append(chunk)
        }

        // Run on a background queue, matching AVAudioEngine's off-main-thread render tap.
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                processor.process(buffer)
                processor.setMuted(true)
                processor.process(buffer)
                continuation.resume()
            }
        }

        let chunks = box.snapshot()
        #expect(chunks.count >= 2)
        #expect(chunks.allSatisfy { $0.count == 640 })
    }
}

private nonisolated final class LockedChunks: @unchecked Sendable {
    private let lock = NSLock()
    private var chunks: [Data] = []
    func append(_ data: Data) { lock.lock(); chunks.append(data); lock.unlock() }
    func snapshot() -> [Data] { lock.lock(); defer { lock.unlock() }; return chunks }
}

// MARK: - Test doubles

private final class MockChannelLink: LiveVoiceChannelLink {
    let botId: String
    var posted: [(String, String)] = []
    var posts: [ChannelPost] = []
    var openQuestions: [LiveVoiceOpenQuestion] = []
    var working = false
    var offline = false
    var checks = 0

    init(botId: String) { self.botId = botId }

    func postMessage(id: String, text: String) async throws {
        posted.append((id, text))
        posts.append(ChannelPost(id: id, senderId: "user-1", isAgent: false, name: "You", text: text, sentAt: .now))
    }

    func readPosts() async throws -> [ChannelPost] { posts }
    func readOpenQuestions() async throws -> [LiveVoiceOpenQuestion] { openQuestions }
    func isBotWorking() async -> Bool { working }
    func isBotOffline() async -> Bool {
        checks += 1
        return offline
    }

    /// Returns once the bridge's own check after posting is over, as this is the last thing it asks.
    /// A check asked for during that one is only queued, so its result would not be there yet.
    func waitForFirstCheck() async {
        for _ in 0..<1000 where checks == 0 { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

private final class MockVoiceAPI: LiveVoiceAPIClient {
    var startCalls: [String] = []
    var renewCalls: [String] = []
    var endCalls: [(callId: String, usage: [String: Double]?)] = []
    var startGrants: [LiveVoiceGrant] = []
    var renewGrants: [LiveVoiceGrant] = []
    var startError: Error?
    var renewError: Error?

    func startCall(sessionId: String) async throws -> LiveVoiceGrant {
        startCalls.append(sessionId)
        if let startError { throw startError }
        return startGrants.removeFirst()
    }

    func renewCall(callId: String) async throws -> LiveVoiceGrant {
        renewCalls.append(callId)
        if let renewError { throw renewError }
        return renewGrants.removeFirst()
    }

    func endCall(callId: String, usage: [String: Double]?) async {
        endCalls.append((callId, usage))
    }
}

private final class MockConnection: LiveVoiceSocketConnection {
    let url: URL
    let onOpen: @MainActor @Sendable () -> Void
    let onMessage: @MainActor @Sendable (Data) -> Void
    let onClose: @MainActor @Sendable (Error?) -> Void
    var sentTexts: [String] = []
    var closed = false

    init(
        url: URL,
        onOpen: @escaping @MainActor @Sendable () -> Void,
        onMessage: @escaping @MainActor @Sendable (Data) -> Void,
        onClose: @escaping @MainActor @Sendable (Error?) -> Void
    ) {
        self.url = url
        self.onOpen = onOpen
        self.onMessage = onMessage
        self.onClose = onClose
    }

    func send(text: String) { sentTexts.append(text) }
    func close() { closed = true }

    func triggerOpen() { onOpen() }
    func triggerMessage(_ text: String) { onMessage(Data(text.utf8)) }
    func triggerClose(_ error: Error? = nil) { onClose(error) }
}

private final class MockTransport: LiveVoiceTransport {
    var connections: [MockConnection] = []

    func open(
        url: URL,
        onOpen: @escaping @MainActor @Sendable () -> Void,
        onMessage: @escaping @MainActor @Sendable (Data) -> Void,
        onClose: @escaping @MainActor @Sendable (Error?) -> Void
    ) -> LiveVoiceSocketConnection {
        let conn = MockConnection(url: url, onOpen: onOpen, onMessage: onMessage, onClose: onClose)
        connections.append(conn)
        return conn
    }
}

private final class MockAudio: LiveVoiceAudioController {
    var isMuted = false
    var started = false
    var stopped = false
    var clearCount = 0
    var enqueuedChunks: [Data] = []
    private var onPlaybackChange: (@MainActor (Bool) -> Void)?

    private var onInterrupted: (@MainActor () -> Void)?

    func start(
        onAudio: @escaping @Sendable (Data) -> Void,
        onPlaybackChange: @escaping @MainActor (Bool) -> Void,
        onInterrupted: @escaping @MainActor () -> Void
    ) throws {
        started = true
        self.onPlaybackChange = onPlaybackChange
        self.onInterrupted = onInterrupted
    }

    func triggerInterrupted() {
        onInterrupted?()
    }

    func enqueueOutput(pcm24kInt16: Data) {
        enqueuedChunks.append(pcm24kInt16)
        onPlaybackChange?(true)
    }

    func clearOutput() {
        clearCount += 1
        onPlaybackChange?(false)
    }

    func stop() {
        stopped = true
        onPlaybackChange?(false)
    }
}
