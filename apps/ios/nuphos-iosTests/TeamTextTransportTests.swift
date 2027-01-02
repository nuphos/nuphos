import Foundation
import Network
import Testing
@testable import nuphos_ios

/// What leaves the app and what it reads in an end-to-end encrypted team, against a server that answers what
/// each test says.
@Suite(.serialized) @MainActor
struct TeamTextTransportTests {
    private static let team = "team-text-transport"
    private static let key = Data(repeating: 0x22, count: 32)

    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var sent: [(method: String, path: String, body: String)] = []
        nonisolated(unsafe) static var state = "{}"
        nonisolated(unsafe) static var stateCode = 200
        nonisolated(unsafe) static var reply = "{}"
        nonisolated(unsafe) static var replyCode = 200
        nonisolated(unsafe) static var type = "application/json"
        /// The path that never answers.
        nonisolated(unsafe) static var silent: String?

        override class func canInit(with request: URLRequest) -> Bool {
            request.value(forHTTPHeaderField: "Authorization") == "Bearer team-text-transport"
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            var body = Data()
            if let stream = request.httpBodyStream {
                stream.open()
                var buffer = [UInt8](repeating: 0, count: 4096)
                while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { body.append(buffer, count: count) }
            }
            Self.sent.append((request.httpMethod ?? "", url.path, String(decoding: body, as: UTF8.self)))
            if url.path == Self.silent { return }
            let about = url.path == "/api/teams/team-text-transport"
            client?.urlProtocol(self, didReceive: HTTPURLResponse(
                url: url, statusCode: about ? Self.stateCode : Self.replyCode, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": about ? "application/json" : Self.type]
            )!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data((about ? Self.state : Self.reply).utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    /// The opened keys, how often they were asked for, and the clock.
    private final class Host {
        var held = TeamKeys.Held(keys: [2: TeamTextTransportTests.key])
        var opens = 0
        var clock = ContinuousClock.now
    }

    private let host = Host()

    private func signedIn(_ test: () async throws -> Void) async throws {
        URLProtocol.registerClass(Backend.self)
        (Backend.sent, Backend.stateCode, Backend.reply, Backend.replyCode, Backend.type) = ([], 200, "{}", 200, "application/json")
        Backend.state = #"{"encryption":{"state":"on"}}"#
        let keys = TeamKeys.shared
        let host = host
        keys.lock()
        keys.encrypted = []
        keys.now = { host.clock }
        keys.host = { _ in
            host.opens += 1
            return host.held
        }
        defer {
            keys.lock()
            keys.encrypted = []
            keys.host = nil
            keys.now = { .now }
            URLProtocol.unregisterClass(Backend.self)
        }
        try await test()
    }

    private func request(
        _ method: String, _ path: String, _ body: String? = nil, asks: Bool = true, under root: String = "agent"
    ) -> URLRequest {
        var request = URLRequest(url: URL(string: "https://nuphos.test/api/\(root)/\(path)\(asks ? "?teamId=\(Self.team)" : "")")!)
        request.httpMethod = method
        request.httpBody = body.map { Data($0.utf8) }
        request.setValue("Bearer \(Self.team)", forHTTPHeaderField: "Authorization")
        return request
    }
    private func call(
        _ method: String, _ path: String, _ body: String? = nil, asks: Bool = true, under root: String = "agent"
    ) async throws -> (code: Int, text: String) {
        let (data, response) = try await TeamTextTransport.data(for: request(method, path, body, asks: asks, under: root))
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, String(decoding: data, as: UTF8.self))
    }
    private func sealed(_ words: String, _ id: String = "s-1", version: Int = 2, kind: String = "message") throws -> String {
        try TeamEnvelope.seal(
            words, version: version, at: .init(teamId: Self.team, kind: kind, recordId: id, field: kind == "title" ? "title" : "text"),
            with: Self.key)
    }
    private func object(_ text: String) throws -> NSDictionary {
        try #require(JSONSerialization.jsonObject(with: Data(text.utf8)) as? NSDictionary)
    }
    private func opened(_ wire: String) throws -> NSDictionary {
        try #require(TeamText(teamId: Self.team, keys: [2: Self.key]).open(object(wire), in: "s-1") as? NSDictionary)
    }
    private func name(_ words: String) throws -> String {
        try TeamText(teamId: Self.team, keys: [2: Self.key]).sealName(words)
    }
    private var onlyAsked: Bool { Backend.sent.allSatisfy { $0.path == "/api/teams/\(Self.team)" } }

    /// The call in a request's `sealed`, opened. The computer uses one once and only while it is recent, by its
    /// own id and time.
    private func sealedCall(_ wire: NSDictionary) throws -> NSDictionary {
        let sealed = try #require(wire["sealed"] as? String)
        let call = try object(TeamEnvelope.open(
            sealed, at: .init(teamId: Self.team, kind: "message", recordId: "mac", field: "call")
        ) { _ in Self.key })
        let sentAt = try #require(call["sentAt"] as? Double) / 1000
        let age = Date.now.timeIntervalSince1970 - sentAt
        #expect(age > -1 && age < 60)
        #expect(call["device"] as? String == "mac")
        return call
    }

    @Test func settingsForAComputerLeaveAsOneSealedCallForItAndThatRequestAlone() async throws {
        try await signedIn {
            var ids: [String] = []
            for (method, path, tool, agent) in [
                ("PUT", "a-1/custom-provider", "setCustomProvider", "a-1"),
                ("POST", "codex/custom-provider/check", "checkCustomProvider", "codex"),
                ("PUT", "custom", "setCustomAgent", "custom"),
            ] {
                let body = #"{"teamId":"\#(Self.team)","label":"Mine","baseUrl":"https://gw.example/v1","apiKey":"SECRET"}"#
                #expect(try await call(method, "devices/mac/agents/\(path)", body, asks: false).code == 200, "\(path)")
                let wire = try object(#require(Backend.sent.last).body)
                #expect(wire.count == 3 && wire["teamId"] as? String == Self.team && wire["label"] as? String == "Mine", "\(path)")
                let sealed = try sealedCall(wire)
                ids.append(try #require(sealed["id"] as? String))
                #expect(sealed["tool"] as? String == tool, "\(path)")
                let value = ["baseUrl": "https://gw.example/v1", "apiKey": "SECRET"]
                let args = NSDictionary(dictionary: ["agent": agent, "value": value])
                #expect(sealed["args"] as? NSDictionary == args, "\(path)")
            }
            // What a sign-in is answered with goes the same way, beside which sign-in it answers.
            for (runtime, agent) in [("local_u_mac", "claude-code"), ("local_u_mac_codex", "codex"), ("local_u_mac_codex_a-1", "a-1")] {
                let path = "\(Self.team)/agent-runtimes/\(runtime)/login/code"
                #expect(try await call("POST", path, #"{"attemptId":"t-1","code":"SECRET"}"#, asks: false, under: "teams").code == 200)
                let wire = try object(#require(Backend.sent.last).body)
                #expect(wire.count == 2 && wire["attemptId"] as? String == "t-1", "\(runtime)")
                let sealed = try sealedCall(wire)
                ids.append(try #require(sealed["id"] as? String))
                #expect(sealed["tool"] as? String == "answerSignIn", "\(runtime)")
                let args = NSDictionary(dictionary: ["agent": agent, "value": ["code": "SECRET"]])
                #expect(sealed["args"] as? NSDictionary == args, "\(runtime)")
            }
            #expect(Set(ids).count == 6)
            // Adding a built-in agent says nothing worth sealing.
            let added = #"{"teamId":"\#(Self.team)","provider":"codex"}"#
            _ = try await call("POST", "devices/mac/agents", added, asks: false)
            #expect(Backend.sent.last?.body == added)
        }
    }

    @Test func eachWayOfSendingWordsLeavesTheDeviceSealedForItsConversation() async throws {
        try await signedIn {
            let messages = #""messages":[{"id":"m","role":"user","parts":[{"type":"text","text":"SECRET"}]}]"#
            for (method, path, body) in [
                ("POST", "chat", #"{"id":"s-1","teamId":"\#(Self.team)",\#(messages)}"#),
                ("PUT", "conversations/s-1/transcript", #"{"title":"",\#(messages)}"#),
                ("POST", "conversations/s-1/steer", #"{"messageId":"m","text":"SECRET"}"#),
                ("POST", "conversations/s-1/channel-messages", #"{"messageId":"m","text":"SECRET","mentions":["b"]}"#),
                ("POST", "conversations/s-1/decisions/d-1/answer", #"{"text":"SECRET","questions":[{"id":"q","text":"SECRET"}]}"#),
                ("POST", "conversations/s-1/decisions/d-1/resolve", #"{"dismissed":true,"reason":"SECRET"}"#),
                ("PATCH", "conversations/s-1/title", #"{"title":"SECRET"}"#),
                ("PATCH", "conversations/s-1/instructions", #"{"instructions":"SECRET"}"#),
                ("POST", "bots", #"{"title":"SECRET","avatar":"05-rembrandt"}"#),
                ("POST", "channels", #"{"group":true,"title":"SECRET"}"#),
            ] {
                let got1 = try await call(method, path, body, asks: path != "chat").code
                #expect(got1 == 200)
                let last = try #require(Backend.sent.last)
                #expect(last.method == method && last.path == "/api/agent/\(path)")
                #expect(!last.body.contains("SECRET") && last.body.contains("e2e1.2."), "\(path)")
                let (left, meant) = (try opened(last.body), try object(body))
                #expect(left == meant, "\(path)")
            }
            #expect(host.opens == 1)
            #expect(Backend.sent.count { $0.path == "/api/teams/\(Self.team)" } == 1)
        }
    }

    @Test func whatWasPickedLeavesAsOneSealedTextAndTheServersOwnOptionsStay() async throws {
        try await signedIn {
            for (said, meant) in [
                (#"{"choices":["us","eu"]}"#, #"{"text":"us, eu"}"#),
                (#"{"choices":["us"],"text":"later"}"#, #"{"text":"later"}"#),
                (#"{"questions":[{"choices":["us"]},{"choices":["Skip"]}]}"#, #"{"questions":[{"text":"us"},{"choices":["Skip"]}]}"#),
                (#"{"choices":["I'm done"]}"#, #"{"choices":["I'm done"]}"#),
            ] {
                _ = try await call("POST", "conversations/s-1/decisions/d-1/answer", said)
                let last = try #require(Backend.sent.last).body
                #expect(!last.contains(#""us"#) && !last.contains("later"), "\(said)")
                let (left, wanted) = (try opened(last), try object(meant))
                #expect(left == wanted, "\(said)")
            }
        }
    }

    @Test func theWatchReadsAndSendsThroughTheSameEncryption() async throws {
        try await signedIn {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.protocolClasses = [Backend.self]
            let watch = WatchConversationClient(
                tenant: WatchScope(team: Self.team, account: "u", base: URL(string: "https://nuphos.test/api")!),
                bearer: Self.team, consentVersion: "1", configuration: configuration)
            let chat = "7d9f7b1e-3f0a-4a53-9c1c-2f6d1f0a9b11"
            Backend.reply = #"{"messages":[{"id":"m","parts":[{"type":"text","text":"\#(try sealed("Hello", chat))"}]}]}"#
            let read = try await watch.detail(chat, tail: 1).messages?.first?.parts?.first?.text
            #expect(read == "Hello")
            _ = try await watch.post("agent/conversations/\(chat)/channel-messages", body: ["text": "SECRET"])
            let sent = try #require(Backend.sent.last)
            #expect(sent.path.hasSuffix("/channel-messages") && !sent.body.contains("SECRET") && sent.body.contains("e2e1.2."))
            Backend.sent = []
            host.held = .init(missing: .locked)
            TeamKeys.shared.lock()
            await #expect(throws: LiveProblem.self) {
                _ = try await watch.post("agent/conversations/\(chat)/channel-messages", body: ["text": "SECRET"])
            }
            #expect(!Backend.sent.contains { $0.body.contains("SECRET") })
        }
    }

    @Test func aTitleIsSealedAsANameAndOneMadeFromTheHistoryIsCut() async throws {
        try await signedIn {
            let long = String(repeating: "é", count: 300)
            for (method, path, kept) in [("PATCH", "conversations/s-1/title", 300), ("PUT", "conversations/s-1/transcript", 120)] {
                _ = try await call(method, path, #"{"title":"\#(long)"}"#)
                let body = Backend.sent.last?.body ?? ""
                #expect(try (object(body)["title"] as? String)?.hasPrefix("sealed-for:name:e2e1.2.") == true)
                #expect(try opened(body) == ["title": String(repeating: "é", count: kept)])
            }
        }
    }

    @Test func aBotsInstructionsAreSealedWholeAsANameAndEmptyOnesClearThem() async throws {
        try await signedIn {
            let (path, long) = ("conversations/s-1/instructions", String(repeating: "é", count: 300))
            Backend.reply = #"{"instructions":"\#(try name(long))"}"#
            let saved = try object(try await call("PATCH", path, #"{"instructions":"\#(long)"}"#).text)
            #expect(saved == ["instructions": long])
            let body = Backend.sent.last?.body ?? ""
            #expect(try (object(body)["instructions"] as? String)?.hasPrefix("sealed-for:name:e2e1.2.") == true)
            #expect(try opened(body) == ["instructions": long])
            _ = try await call("PATCH", path, #"{"instructions":""}"#)
            #expect(Backend.sent.last?.body == #"{"instructions":""}"#)
        }
    }

    @Test func aNameOpensInAnyAnswerAndTheRestOfItStays() async throws {
        try await signedIn {
            let (ada, words) = (try name("Ada"), try sealed("words"))
            Backend.reply = #"{"agents":[{"sessionId":"b-1","title":"\#(ada)","text":"\#(words)"}]}"#
            let directory = try object(try await call("GET", "team-directory").text)
            #expect(directory == ["agents": [["sessionId": "b-1", "title": "Ada", "text": words]]])
            // The team is named in the path alone, and is still to be asked about.
            TeamKeys.shared.lock()
            TeamKeys.shared.encrypted = []
            let ofTeam = try object(try await call("GET", "\(Self.team)/triggers", asks: false, under: "teams").text)
            #expect(ofTeam == directory)
            let opens = host.opens
            for path in ["\(Self.team)/vault", "\(Self.team)/attachments/f"] {
                let untouched = try await call("GET", path, asks: false, under: "teams").text
                #expect(untouched == Backend.reply)
            }
            #expect(host.opens == opens)
        }
    }

    @Test func theChatsABotWasBroughtIntoOpenEachAsItself() async throws {
        try await signedIn {
            Backend.reply = """
            {"chats":[{"sessionId":"c-1","title":"\(try sealed("Launch", "c-1", kind: "title"))","bots":[]},
             {"sessionId":"c-2","title":"","bots":["Ada"]}]}
            """
            let chats = try object(try await call("GET", "conversations/bot-1/guest-chats").text)
            #expect(chats == ["chats": [
                ["sessionId": "c-1", "title": "Launch", "bots": [String]()], ["sessionId": "c-2", "title": "", "bots": ["Ada"]],
            ]])
            Backend.reply = #"{"messages":[{"index":0,"text":"\#(try sealed("hello", "c-1"))"}]}"#
            let chat = try object(try await call("GET", "conversations/bot-1/guest-chats/c-1").text)
            #expect(chat == ["messages": [["index": 0, "text": "hello"]]])
        }
    }

    @Test func aTeamThatDoesNotEncryptGetsTheWordsAsTheyAre() async throws {
        try await signedIn {
            let body = #"{"messageId":"m", "text":"plain"}"#
            for state in ["{}", #"{"encryption":{"state":"off"}}"#] {
                Backend.state = state
                _ = try await call("POST", "conversations/s-1/steer", body)
                #expect(Backend.sent.last?.body == body)
            }
            #expect(host.opens == 0)
            // Turned on elsewhere since: the next send is sealed.
            Backend.state = #"{"encryption":{"state":"enabling"}}"#
            _ = try await call("POST", "conversations/s-1/steer", body)
            #expect(Backend.sent.last?.body.contains("plain") == false)
        }
    }

    @Test func nothingIsSentWhileItIsUnknownWhetherTheTeamEncrypts() async throws {
        try await signedIn {
            Backend.stateCode = 503
            let got3 = try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#).code
            #expect(got3 == 503)
            (Backend.stateCode, Backend.state) = (200, "<html>")
            await #expect(throws: (any Error).self) { try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#) }
            #expect(Backend.sent.count == 2 && onlyAsked)
        }
    }

    @Test func withoutTheKeyASendIsRefusedWithTheReason() async throws {
        try await signedIn {
            for missing in [TeamKeys.Missing.noAccess, .locked, .failed] {
                host.held = .init(missing: missing)
                TeamKeys.shared.lock()
                let answer = try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#)
                #expect(answer.code == 422)
                let error = try object(answer.text)["error"] as? [String: Any]
                #expect(error?["message"] as? String == missing.send)
            }
            TeamKeys.shared.host = nil
            TeamKeys.shared.lock()
            let got4 = try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#).code
            #expect(got4 == 422)
            // A turn is refused the same way, before its stream opens.
            await #expect(throws: SSEClient.Failure.self) {
                for try await _ in events(#"{"id":"s-1","teamId":"\#(Self.team)","messages":[]}"#) {}
            }
            #expect(onlyAsked)
        }
    }

    @Test func aTeamKnownToEncryptIsRememberedByTheNextLaunchAndTheNextAccount() async throws {
        try await signedIn {
            #expect(!TeamKeys().encrypts(Self.team))
            _ = try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#)
            TeamKeyVault.signedIn(token: nil, userId: "another")
            TeamKeyVault.signedIn(token: nil, userId: nil)
            #expect(TeamKeys.shared.encrypts(Self.team))
            #expect(TeamKeys().encrypts(Self.team))
        }
    }

    @Test func whatIsReadIsOpenedRowsByTheirOwnConversation() async throws {
        try await signedIn {
            Backend.reply = """
            {"conversations":[{"sessionId":"a","title":"\(try sealed("Alpha", "a", kind: "title"))"},
             {"sessionId":"b","title":"\(try sealed("Beta", "b", kind: "title"))"}]}
            """
            let rows = try object(try await call("GET", "conversations").text)
            #expect(rows == ["conversations": [["sessionId": "a", "title": "Alpha"], ["sessionId": "b", "title": "Beta"]]])
            Backend.reply = #"{"messages":[{"id":"m","mine":true,"text":"\#(try sealed(#"queued "words""#))"}]}"#
            let queue = try object(try await call("GET", "conversations/s-1/queue").text)
            #expect(queue == ["messages": [["id": "m", "mine": true, "text": #"queued "words""#]]])
            #expect(TeamKeys.shared.encrypts(Self.team))
        }
    }

    private func events(_ body: String) -> AsyncThrowingStream<SSEEvent, Error> {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Backend.self]
        return SSEClient.events(for: request("POST", "chat", body, asks: false), configuration: configuration)
    }

    @Test func aRunningTurnIsOpenedEventByEvent() async throws {
        try await signedIn {
            Backend.type = "text/event-stream"
            Backend.reply = ": ping\n\ndata: {\"type\":\"text-delta\",\"delta\":\"\(try sealed("one"))\(try sealed(" two"))\"}\n\ndata: {\"type\":\"finish\"}\n\ndata: [DONE]"
            var read: [String] = []
            for try await event in events(#"{"id":"s-1","teamId":"\#(Self.team)","messages":[]}"#) { read.append(event.data) }
            let got5 = try object(read.first ?? "")
            #expect(got5 == ["type": "text-delta", "delta": "one two"])
            #expect(read.dropFirst() == [#"{"type":"finish"}"#, "[DONE]"])
        }
    }

    @Test func aRunningTurnIsReadWithoutTheMarkThatCameWithIt() async throws {
        try await signedIn {
            let quoted = TeamText.unreadable + "quoted"
            Backend.type = "text/event-stream"
            Backend.reply = "data: {\"delta\":\"\(quoted)\"}\n\ndata: {\"delta\":\"\(try sealed(quoted))\"}\n\ndata: [DONE]"
            var read: [String] = []
            for try await event in events(#"{"id":"s-1","teamId":"\#(Self.team)","messages":[]}"#) { read.append(event.data) }
            #expect(read == [#"{"delta":"quoted"}"#, #"{"delta":"quoted"}"#, "[DONE]"])
        }
    }

    @Test func wordsThatCannotBeOpenedSaySoAndAreNeverSentBack() async throws {
        try await signedIn {
            Backend.reply = #"{"text":"\#(try sealed("SECRET"))","other":"\#(try sealed("SECRET", "s-9"))"}"#
            let other = try object(try await call("GET", "conversations/s-1").text)["other"] as? String
            #expect(other?.hasPrefix(TeamText.unreadable) == true)
            host.held = .init(missing: .locked)
            TeamKeys.shared.lock()
            let read = try await call("GET", "conversations/s-1").text
            #expect(!read.contains("e2e1."))
            let shown = try #require(try object(read)["text"] as? String)
            #expect(shown == TeamText.unreadable + TeamKeys.Missing.locked.read)
            func message(_ text: String) -> ChatMessage { ChatMessage(role: .user, parts: [.text(.init(text: text, state: .done))]) }
            #expect(message(shown).isIncomplete && !message(shown).isUnreadable && !message("fine").isIncomplete)
            let window = ChatMessage.transcriptWindow([message("a"), message(shown), message("b")], base: 4, full: true)
            #expect(window.messages.count == 1 && window.baseIndex == 6)
            host.held = .init(keys: [2: Self.key])
            let back = String(decoding: try JSONSerialization.data(withJSONObject: ["messages": [["id": "m", "parts": [["type": "text", "text": shown]]]]]), as: UTF8.self)
            let got6 = try await call("PUT", "conversations/s-1/transcript", back).code
            #expect(got6 == 422)
            #expect(Backend.sent.allSatisfy { $0.method == "GET" })
        }
    }

    @Test func wordsThatCameWithTheMarkOfWhatCannotBeOpenedAreReadWithoutIt() async throws {
        try await signedIn {
            let quoted = TeamText.unreadable + "quoted"
            Backend.reply = #"{"text":"\#(quoted)","other":"\#(try sealed(quoted))","moved":"\#(try sealed("SECRET", "s-9"))"}"#
            let read = try object(try await call("GET", "conversations/s-1").text)
            #expect(read["text"] as? String == "quoted")
            #expect(read["other"] as? String == "quoted")
            #expect((read["moved"] as? String)?.hasPrefix(TeamText.unreadable) == true)
            // Nothing in it is sealed, as in a team that does not encrypt.
            Backend.reply = #"{"text":"\#(quoted)"}"#
            let plain = try await call("GET", "conversations/s-1").text
            #expect(plain == #"{"text":"quoted"}"#)
        }
    }

    /// A message that did not open is not searched, and the search says so.
    @Test func aSearchLeavesOutWhatCannotBeOpened() async throws {
        NuphosAPI.rememberOrigin("https://nuphos.test/api", token: Self.team)
        try await signedIn {
            func message(_ id: String, _ text: String) -> String {
                #"{"id":"\#(id)","role":"user","createdAt":"2026-11-03T09:20:00.000Z","metadata":{"version":1,"sender":{"type":"user","id":"u1","displayName":"Ann"},"sentAt":"2026-11-03T09:20:00.000Z"},"parts":[{"type":"text","text":"\#(text)"}]}"#
            }
            let (read, moved) = (message("m0", try sealed("The harbour hall")), message("m1", try sealed("The harbour hall", "s-9")))
            Backend.reply = #"{"firstIndex":0,"messages":[\#(read),\#(moved)]}"#
            let search = ChannelSearch(token: "team-text-transport", teamId: Self.team, channelId: "s-1")
            await search.read()
            await search.match("harbour")
            #expect(search.complete && search.unreadable)
            #expect(search.hits.map(\.id) == ["m0"])
            await search.match("decrypt")
            #expect(search.hits.isEmpty)
        }
    }

    @Test func anUnlockThatWasDeclinedIsAskedForAgainOnlyToSend() async throws {
        try await signedIn {
            host.held = .init(missing: .locked)
            Backend.reply = #"{"text":"\#(try sealed("words"))"}"#
            for _ in 0..<3 {
                _ = try await call("GET", "conversations/s-1")
                host.clock += .seconds(120)
            }
            #expect(host.opens == 1)
            host.held = .init(keys: [2: Self.key])
            _ = try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#)
            #expect(host.opens == 2)
            let read = try object(try await call("GET", "conversations/s-1").text)
            #expect(read == ["text": "words"])
        }
    }

    @Test func aVersionThisDeviceLacksIsLookedForOnceAMinuteAndWhatItHoldsStays() async throws {
        try await signedIn {
            Backend.reply = #"{"text":"\#(try sealed("words", version: 3))"}"#
            for _ in 0..<3 { _ = try await call("GET", "conversations/s-1") }
            #expect(host.opens == 1)
            host.clock += .seconds(60)
            host.held = .init(missing: .failed)
            _ = try await call("GET", "conversations/s-1")
            #expect(host.opens == 2)
            let got7 = try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#).code
            #expect(got7 == 200)
            host.clock += .seconds(60)
            host.held = .init(keys: [2: Self.key, 3: Self.key])
            let read = try object(try await call("GET", "conversations/s-1").text)
            #expect(read == ["text": "words"])
        }
    }

    /// Anyone in a chat can type an envelope: it must not stop a team that does not encrypt from sending.
    @Test(arguments: [true, false])
    func anEnvelopeReadInATeamThatDoesNotEncryptLeavesSendingAlone(withKey: Bool) async throws {
        try await signedIn {
            if !withKey { host.held = .init(missing: .noAccess) }
            Backend.state = #"{"encryption":{"state":"off"}}"#
            Backend.reply = #"{"text":"\#(try sealed("words"))"}"#
            let got8 = try await call("GET", "conversations/s-1").text
            #expect(got8 == Backend.reply)
            Backend.reply = "{}"
            let answer = try await call("POST", "conversations/s-1/steer", #"{"text":"plain"}"#)
            #expect(answer.code == 200)
            #expect(Backend.sent.last?.body == #"{"text":"plain"}"#)
            #expect(host.opens == 0)
        }
    }

    @Test func anEnvelopeIsNotOpenedWhileItIsUnknownWhetherTheTeamEncrypts() async throws {
        try await signedIn {
            Backend.stateCode = 503
            Backend.reply = #"{"text":"\#(try sealed("words"))"}"#
            let answer = try await call("GET", "conversations/s-1")
            #expect(answer.code == 503 && !answer.text.contains("e2e1."))
            #expect(host.opens == 0 && !TeamKeys.shared.encrypts(Self.team))
        }
    }

    @Test func onlyAnAnswerThatNamesTheNoticeAsksForItsSetting() async throws {
        nonisolated(unsafe) var asked = 0
        let watch = NotificationCenter.default.addObserver(forName: TeamTextTransport.noticeRequired, object: nil, queue: nil) { _ in asked += 1 }
        defer { NotificationCenter.default.removeObserver(watch) }
        try await signedIn {
            Backend.state = #"{"encryption":{"state":"off"}}"#
            for (code, error, expected) in [
                (200, "ai_consent_required", 0), (403, "forbidden", 0), (403, "ai_consent_required", 1),
            ] {
                (Backend.replyCode, Backend.reply, asked) = (code, #"{"error":{"code":"\#(error)"}}"#, 0)
                let answer = try await call("GET", "conversations/s-1")
                #expect(answer.code == code && answer.text == Backend.reply && asked == expected)
            }
        }
    }

    @Test func aRefusalWhoseBodyIsNotReadAsksForTheSetting() async throws {
        NuphosAPI.rememberOrigin("https://nuphos.test/api", token: Self.team)
        nonisolated(unsafe) var asked = 0
        let watch = NotificationCenter.default.addObserver(forName: TeamTextTransport.noticeRequired, object: nil, queue: nil) { _ in asked += 1 }
        defer { NotificationCenter.default.removeObserver(watch) }
        try await signedIn {
            Backend.state = #"{"encryption":{"state":"off"}}"#
            for (code, expected) in [(500, 0), (403, 1)] {
                (Backend.replyCode, asked) = (code, 0)
                await #expect(throws: NuphosAPI.Failure.self) {
                    try await AgentChatAPI.reply(token: Self.team, teamId: Self.team, sessionId: "s-1", text: "plain")
                }
                #expect(Backend.sent.last?.path == "/api/agent/chat")
                #expect(asked == expected, "\(code)")
            }
        }
    }

    /// Whichever step takes too long, a notification reply gives up while the app can still say so, and stays unsent.
    @Test(.timeLimit(.minutes(1)), arguments: ["/api/teams/team-text-transport", "/api/agent/chat", "team key"])
    func aReplyThatGetsNoAnswerGivesUp(stalled: String) async throws {
        NuphosAPI.rememberOrigin("https://nuphos.test/api", token: Self.team)
        defer { Backend.silent = nil }
        try await signedIn {
            let slowKey = stalled == "team key"
            var opened = false
            if slowKey {
                let held = host.held
                TeamKeys.shared.host = { _ in
                    try? await Task.sleep(for: .seconds(2))
                    opened = true
                    return held
                }
            } else {
                Backend.state = #"{"encryption":{"state":"off"}}"#
                Backend.silent = stalled
            }
            await #expect {
                try await AgentChatAPI.reply(
                    token: Self.team, teamId: Self.team, sessionId: "s-1", text: "plain", within: .milliseconds(200))
            } throws: { ($0 as? URLError)?.code == .timedOut }
            guard slowKey else { return #expect(Backend.sent.last?.path == stalled) }
            #expect(!opened)
            _ = await TeamKeys.shared.keys(Self.team, versions: [])
            try await Task.sleep(for: .milliseconds(500))
            #expect(opened && onlyAsked)
        }
    }

    /// The terminal and the desktop view each connect once here, to a server that refuses the connection.
    @Test func aRefusedConnectionAsksForTheSettingOnce() async throws {
        nonisolated(unsafe) var asked = 0
        let watch = NotificationCenter.default.addObserver(forName: TeamTextTransport.noticeRequired, object: nil, queue: nil) { _ in asked += 1 }
        defer { NotificationCenter.default.removeObserver(watch) }
        for (answer, expected) in [("409 Conflict", 0), ("500 Internal Server Error", 0), ("403 Forbidden", 1)] {
            let server = try refusing(answer)
            defer { server.cancel() }
            let token = "refused-\(answer.prefix(3))"
            NuphosAPI.rememberOrigin("http://127.0.0.1:\(server.port!.rawValue)", token: token)
            func failed(_ done: () -> Bool) async throws {
                for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(50)) }
                #expect(done(), "The connection did not fail on \(answer)")
            }

            asked = 0
            let terminal = TerminalSession(teamId: "t", sessionId: "s", token: token)
            terminal.start()
            defer { terminal.stop() }
            try await failed { if case .failed = terminal.phase { true } else { false } }
            #expect(asked == expected, "terminal, \(answer)")

            asked = 0
            let desktop = DesktopSession(teamId: "t", sessionId: "s", token: token, display: 0, device: "d")
            desktop.firstPicture = .seconds(60) // Only the refusal may end it here, not the wait for a picture.
            desktop.start()
            defer { desktop.stop() }
            try await failed { if case .failed = desktop.phase { true } else { false } }
            #expect(asked == expected, "desktop, \(answer)")
        }
    }

    @Test func aRefusedTeamLookupAsksForTheSettingOnce() async throws {
        nonisolated(unsafe) var asked = 0
        let watch = NotificationCenter.default.addObserver(forName: TeamTextTransport.noticeRequired, object: nil, queue: nil) { _ in asked += 1 }
        defer { NotificationCenter.default.removeObserver(watch) }
        try await signedIn {
            Backend.stateCode = 403
            Backend.state = #"{"error":{"code":"ai_consent_required"}}"#
            let code = try await call("POST", "conversations/s-1/steer", #"{"messageId":"m","text":"plain"}"#).code
            #expect(code == 403 && asked == 1 && onlyAsked)
            asked = 0
            await #expect(throws: SSEClient.Failure.self) {
                for try await _ in events(#"{"id":"s-1","teamId":"\#(Self.team)","messages":[]}"#) {}
            }
            #expect(asked == 1 && onlyAsked)
        }
    }

    @Test func wordsForNoNamedTeamAreRefusedAndNothingLeaves() async throws {
        try await signedIn {
            for (method, path) in [
                ("POST", "conversations/s-1/steer"), ("POST", "chat"), ("PUT", "devices/d-1/agents/codex/custom-provider"),
            ] {
                let code = try await call(method, path, #"{"text":"SECRET"}"#, asks: false).code
                #expect(code == 422, "\(path)")
            }
            #expect(Backend.sent.isEmpty)
            let read = try await call("GET", "conversations", asks: false).code
            #expect(read == 200, "a read needs none")
        }
    }

    @Test func otherRequestsPassUntouched() async throws {
        try await signedIn {
            Backend.reply = #"{"text":"\#(try sealed("words"))"}"#
            let got9 = try await call("GET", "runtimes").text
            #expect(got9 == Backend.reply)
            let got10 = try await call("GET", "conversations/s-1/attachments/g").text
            #expect(got10 == Backend.reply)
            #expect(host.opens == 0)
        }
    }
}
