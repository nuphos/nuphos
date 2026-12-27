import Foundation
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
        nonisolated(unsafe) static var type = "application/json"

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
            let about = url.path == "/api/teams/team-text-transport"
            client?.urlProtocol(self, didReceive: HTTPURLResponse(
                url: url, statusCode: about ? Self.stateCode : 200, httpVersion: "HTTP/1.1",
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
        (Backend.sent, Backend.stateCode, Backend.reply, Backend.type) = ([], 200, "{}", "application/json")
        Backend.state = #"{"encryption":{"state":"on"}}"#
        let keys = TeamKeys.shared
        let host = host
        keys.identityReset()
        keys.now = { host.clock }
        keys.host = { _ in
            host.opens += 1
            return host.held
        }
        defer {
            keys.identityReset()
            keys.host = nil
            keys.now = { .now }
            URLProtocol.unregisterClass(Backend.self)
        }
        try await test()
    }

    private func request(_ method: String, _ path: String, _ body: String? = nil, asks: Bool = true) -> URLRequest {
        var request = URLRequest(url: URL(string: "https://nuphos.test/api/agent/\(path)\(asks ? "?teamId=\(Self.team)" : "")")!)
        request.httpMethod = method
        request.httpBody = body.map { Data($0.utf8) }
        request.setValue("Bearer \(Self.team)", forHTTPHeaderField: "Authorization")
        return request
    }
    private func call(_ method: String, _ path: String, _ body: String? = nil, asks: Bool = true) async throws -> (code: Int, text: String) {
        let (data, response) = try await TeamTextTransport.data(for: request(method, path, body, asks: asks))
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
    private var onlyAsked: Bool { Backend.sent.allSatisfy { $0.path == "/api/teams/\(Self.team)" } }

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
            ] {
                #expect(try await call(method, path, body, asks: path != "chat").code == 200)
                let last = try #require(Backend.sent.last)
                #expect(last.method == method && last.path == "/api/agent/\(path)")
                #expect(!last.body.contains("SECRET") && last.body.contains("e2e1.2."), "\(path)")
                #expect(try opened(last.body) == object(body), "\(path)")
            }
            #expect(host.opens == 1)
            #expect(Backend.sent.count { $0.path == "/api/teams/\(Self.team)" } == 1)
        }
    }

    @Test func aTitleMadeFromTheHistoryIsNotSent() async throws {
        try await signedIn {
            _ = try await call("PUT", "conversations/s-1/transcript", #"{"title":"SECRET","messages":[]}"#)
            #expect(try object(Backend.sent.last?.body ?? "") == ["title": "", "messages": [Any]()])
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
            #expect(try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#).code == 503)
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
                #expect((try object(answer.text)["error"] as? [String: Any])?["message"] as? String == missing.send)
            }
            TeamKeys.shared.host = nil
            TeamKeys.shared.lock()
            #expect(try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#).code == 422)
            // A turn is refused the same way, before its stream opens.
            await #expect(throws: SSEClient.Failure.self) {
                for try await _ in events(#"{"id":"s-1","teamId":"\#(Self.team)","messages":[]}"#) {}
            }
            #expect(onlyAsked)
        }
    }

    @Test func whatIsReadIsOpenedRowsByTheirOwnConversation() async throws {
        try await signedIn {
            Backend.reply = """
            {"conversations":[{"sessionId":"a","title":"\(try sealed("Alpha", "a", kind: "title"))"},
             {"sessionId":"b","title":"\(try sealed("Beta", "b", kind: "title"))"}]}
            """
            #expect(try object(try await call("GET", "conversations").text)
                == object(#"{"conversations":[{"sessionId":"a","title":"Alpha"},{"sessionId":"b","title":"Beta"}]}"#))
            Backend.reply = #"{"messages":[{"id":"m","mine":true,"text":"\#(try sealed(#"queued "words""#))"}]}"#
            #expect(try object(try await call("GET", "conversations/s-1/queue").text)
                == object(#"{"messages":[{"id":"m","mine":true,"text":"queued \"words\""}]}"#))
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
            #expect(try object(read.first ?? "") == ["type": "text-delta", "delta": "one two"])
            #expect(read.dropFirst() == [#"{"type":"finish"}"#, "[DONE]"])
        }
    }

    @Test func wordsThatCannotBeOpenedSaySoAndAreNeverSentBack() async throws {
        try await signedIn {
            Backend.reply = #"{"text":"\#(try sealed("SECRET"))","other":"\#(try sealed("SECRET", "s-9"))"}"#
            #expect((try object(try await call("GET", "conversations/s-1").text)["other"] as? String)?.hasPrefix(TeamText.unreadable) == true)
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
            #expect(try await call("PUT", "conversations/s-1/transcript", back).code == 422)
            #expect(Backend.sent.allSatisfy { $0.method == "GET" })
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
            #expect(try object(try await call("GET", "conversations/s-1").text) == ["text": "words"])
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
            #expect(try await call("POST", "conversations/s-1/steer", #"{"text":"SECRET"}"#).code == 200)
            host.clock += .seconds(60)
            host.held = .init(keys: [2: Self.key, 3: Self.key])
            #expect(try object(try await call("GET", "conversations/s-1").text) == ["text": "words"])
        }
    }

    @Test func otherRequestsPassUntouched() async throws {
        try await signedIn {
            Backend.reply = #"{"text":"\#(try sealed("words"))"}"#
            #expect(try await call("GET", "runtimes").text == Backend.reply)
            #expect(try await call("GET", "conversations/s-1/attachments/g").text == Backend.reply)
            #expect(host.opens == 0)
        }
    }
}
