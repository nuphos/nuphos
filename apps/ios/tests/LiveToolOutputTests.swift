import Foundation
import ObjectiveC
import Observation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// Stand-ins for what the sources under test only name.
final class Analytics {
    static let shared = Analytics()
    func track(_ event: String, teamID: String? = nil, properties: [String: Any] = [:]) {}
}

@Observable final class AuthSession { var user: NuphosUser? }

/// A conversation whose run stays open: each attach is kept, and the test sends
/// frames down the newest one.
private final class Backend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var attaches: [Backend] = []
    nonisolated(unsafe) static var stream = "run-1"
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        if request.httpMethod == "POST", url.path.hasSuffix("/agent/chat") {
            respond(url, 200, "text/event-stream")
            DispatchQueue.main.sync { Self.attaches.append(self) }
            return
        }
        let parts = url.pathComponents
        if request.httpMethod == "GET", parts.count >= 2, parts[parts.count - 2] == "conversations", let id = parts.last {
            return answer(url, 200, """
            {"sessionId":"\(id)","teamId":"team","title":"\(id)","isOwner":true,"readOnly":false,"messagesFirstIndex":0,
             "agentRuntime":"codex","activeRun":{"streamId":"\(Self.stream)"},
             "messages":[{"id":"u1","role":"user","parts":[{"type":"text","text":"Run the checks"}]}]}
            """)
        }
        // A resume first asks whether its team encrypts; this one does not.
        answer(url, parts.dropLast().last == "teams" ? 200 : 404, "{}")
    }
    private func respond(_ url: URL, _ status: Int, _ type: String) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                               headerFields: ["Content-Type": type])!,
                            cacheStoragePolicy: .notAllowed)
    }
    private func answer(_ url: URL, _ status: Int, _ body: String) {
        respond(url, status, "application/json")
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    /// Stamped when sent, as the server stamps every frame: without it, which of
    /// two runtime readings is newer is down to clock rounding.
    func send(_ frames: [String]) {
        let stamp = #"{"emittedAt":\#(Date.now.timeIntervalSince1970 * 1000),"#
        client?.urlProtocol(self, didLoad: Data(frames.map { "data: \(stamp)\($0.dropFirst())\n\n" }.joined().utf8))
    }
    override func stopLoading() {}
}

/// `SSEClient` builds its session from `URLSessionConfiguration.default`, which
/// `URLProtocol.registerClass` does not reach: put the stub in it.
private extension URLSessionConfiguration {
    @objc class func stubbedDefault() -> URLSessionConfiguration {
        let configuration = stubbedDefault()
        configuration.protocolClasses = [Backend.self]
        return configuration
    }
}

/// #8609: what a running command prints reaches the session from the run's
/// stream, and goes when the command does.
@main
enum LiveToolOutputTests {
    private static func delta(_ text: String, stream: String = "stdout", replace: Bool = false) -> String {
        #"{"type":"tool-output-delta","toolCallId":"c1","toolName":"Bash","stream":"\#(stream)","delta":"\#(text)"\#(replace ? #","replace":true"# : "")}"#
    }
    private static func state(_ status: String) -> String {
        #"{"type":"runtime-state","snapshot":{"schemaVersion":2,"state":"active","tools":[{"id":"c1","terminal":{"status":"\#(status)","command":"npm test"}}]}}"#
    }

    /// Frames are applied in short batches, so what shows is waited for.
    @MainActor
    private static func expect(_ session: ChatSession, _ text: String, _ message: String) async {
        for _ in 0..<60 where session.liveToolOutput.text("c1") != text { try? await Task.sleep(for: .milliseconds(50)) }
        check(session.liveToolOutput.text("c1") == text, "\(message): \"\(session.liveToolOutput.text("c1"))\", not \"\(text)\"")
    }

    /// Reads the conversation and waits for its attach.
    @MainActor
    private static func open(_ id: String) async -> ChatSession {
        let before = Backend.attaches.count
        let session = ChatSession(token: "test-token", teamId: "team", sessionId: id)
        await session.load()
        for _ in 0..<60 where Backend.attaches.count == before { try? await Task.sleep(for: .milliseconds(50)) }
        check(Backend.attaches.count == before + 1, "\(id): attached \(Backend.attaches.count - before) times")
        return session
    }

    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        method_exchangeImplementations(
            class_getClassMethod(URLSessionConfiguration.self, NSSelectorFromString("defaultSessionConfiguration"))!,
            class_getClassMethod(URLSessionConfiguration.self, #selector(URLSessionConfiguration.stubbedDefault))!
        )
        LaunchCache.clear()

        var session = await open("prints")
        let messages = session.messages.count
        func send(_ frames: String...) { Backend.attaches.last?.send(frames) }

        send(state("running"), delta(#"step 1\n"#))
        await expect(session, "step 1\n", "the first line")
        send(delta(#"step 2\n"#))
        await expect(session, "step 1\nstep 2\n", "a later line is added")
        send(delta("redrawn", replace: true))
        await expect(session, "redrawn", "a replacement")
        send(#"{"type":"tool-output-delta","omitted":true}"#, delta("other", stream: "log"), delta("warning", stream: "stderr"))
        await expect(session, "redrawn\nwarning", "standard error after standard output, and nothing for a placeholder")
        check(session.messages.count == messages, "output frames add a message")

        // A conversation of its own: a replacement leaves the other stream's text.
        session = await open("ends")
        for ending in [
            #"{"type":"tool-output-available","toolCallId":"c1","output":"done"}"#,
            #"{"type":"tool-output-error","toolCallId":"c1","errorText":"failed"}"#,
            state("exited"),
            #"{"type":"runtime-state","snapshot":{"schemaVersion":2,"state":"idle","tools":[]}}"#,
        ] {
            send(state("running"), delta("live", replace: true))
            await expect(session, "live", "before \(ending)")
            send(ending)
            await expect(session, "", "after \(ending)")
        }

        // A run read again from its start repeats what was printed; the next run does not.
        send(state("running"), delta(#"step 1\n"#))
        await expect(session, "step 1\n", "before the run is read again")
        for (stream, repeated, shown) in [("run-1", [delta(#"step 1\n"#), delta(#"step 2\n"#)], "step 1\nstep 2\n"),
                                          ("run-2", [delta(#"step 3\n"#)], "step 1\nstep 2\nstep 3\n")] {
            let before = Backend.attaches.count
            // Off screen and back: only a chat that was left reads its run again.
            session.leave()
            Backend.stream = stream
            await session.load()
            for _ in 0..<60 where Backend.attaches.count == before { try? await Task.sleep(for: .milliseconds(50)) }
            check(Backend.attaches.count == before + 1, "\(stream): attached \(Backend.attaches.count - before) times")
            Backend.attaches.last?.send(repeated)
            await expect(session, shown, "\(stream) read from its start")
        }

        LaunchCache.clear()
        print("LiveToolOutputTests passed")
    }
}
