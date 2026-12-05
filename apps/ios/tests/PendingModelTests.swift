import Foundation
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

/// One owned Claude Code chat whose agent is `busy` until told otherwise. A model
/// change is recorded and becomes the current model. Everything else is a 404.
private final class Backend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var busy = true
    nonisolated(unsafe) static var model = "large"
    nonisolated(unsafe) static var changes: [String] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let parts = url.pathComponents
        var status = 404
        var body = "{}"
        if request.httpMethod == "GET", parts.last == "pending" {
            status = 200
            body = """
            {"sessionId":"pending","teamId":"team","title":"pending","isOwner":true,"readOnly":false,"messagesFirstIndex":0,
             "agentRuntime":"claude-code","runtimeId":"claude","runtimeLabel":"Claude Code",
             "messages":[{"id":"m-pending","role":"assistant","parts":[{"type":"text","text":"Stored reply"}]}]}
            """
        } else if parts.last == "model-config" {
            let (busy, model) = DispatchQueue.main.sync {
                if request.httpMethod == "PATCH", let data = Self.body(of: request),
                   let change = try? JSONDecoder().decode([String: String].self, from: data), let value = change["value"] {
                    Self.changes.append(value)
                    Self.model = value
                }
                return (Self.busy, Self.model)
            }
            status = 200
            body = """
            {"status":"\(busy ? "busy" : "ready")","options":[{"id":"model","name":"Model","kind":"model","currentValue":"\(model)",
             "options":[{"value":"large","name":"large"},{"value":"small","name":"small"}]}]}
            """
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                               headerFields: ["Content-Type": "application/json"])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    private static func body(of request: URLRequest) -> Data? {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }
}

/// A model picked during a reply survives the app quitting before the reply ends (#5613).
@main
enum PendingModelTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        LaunchCache.clear()

        var chat: ChatSession? = ChatSession(token: "token", teamId: "team", sessionId: "pending", title: "pending")
        await chat!.load()
        for _ in 0..<200 where chat!.sessionConfig == nil { try? await Task.sleep(for: .milliseconds(25)) }
        check(chat!.sessionConfig?.status == .busy, "The chat did not read its busy model settings")
        await chat!.setSessionConfig(configId: "model", value: "small")
        check(chat!.pendingModelSettings == ["model": "small"], "The pick during the reply was not held")
        check(Backend.changes.isEmpty, "A busy agent was sent a model change")

        // The app quits before the reply ends; the reply then ends without it.
        chat = nil
        Backend.busy = false

        let reopened = ChatSession(token: "token", teamId: "team", sessionId: "pending", title: "pending")
        check(reopened.pendingModelSettings == ["model": "small"],
              "After a relaunch the held pick is \(reopened.pendingModelSettings)")
        await reopened.load()
        for _ in 0..<200 where Backend.changes.isEmpty { try? await Task.sleep(for: .milliseconds(25)) }
        check(Backend.changes == ["small"], "After a relaunch the agent was sent \(Backend.changes)")
        for _ in 0..<200 where !reopened.pendingModelSettings.isEmpty { try? await Task.sleep(for: .milliseconds(25)) }
        check(reopened.pendingModelSettings.isEmpty, "The applied pick is still pending")
        check(reopened.sessionConfig?.model?.currentValue == "small", "The chat shows \(reopened.sessionConfig?.model?.currentValue ?? "blank")")

        // Once applied it is not applied again on the next launch.
        check(ChatSession(token: "token", teamId: "team", sessionId: "pending", title: "pending").pendingModelSettings.isEmpty,
              "An applied pick came back after another relaunch")
        LaunchCache.clear()
        print("Pending model passed")
    }
}
