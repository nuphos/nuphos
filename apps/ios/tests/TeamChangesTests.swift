import Foundation
import ObjectiveC

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// A backend whose first change stream pushes a burst of changes to one Board, and others, then
/// drops; the streams after it stay open. A team named `gone` has no stream at all.
private final class BoardChangesBackend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var streams = 0
    nonisolated(unsafe) static var pushedAt: ContinuousClock.Instant?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        check(request.value(forHTTPHeaderField: "x-nuphos-ai-consent-version") == AccountAPI.aiConsentVersion, "The stream does not name the data sharing notice")
        let gone = url.path.contains("/teams/gone/")
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: gone ? 404 : 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": gone ? "application/json" : "text/event-stream"])!, cacheStoragePolicy: .notAllowed)
        if gone {
            client?.urlProtocol(self, didLoad: Data("{}".utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        Self.streams += 1
        guard Self.streams == 1 else { return }
        let client = client
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) {
            Self.pushedAt = .now
            // One runner run writes its Board a few times; a chat and another Board change too.
            let burst = (1...5).map { _ in "event: board-change\ndata: {\"boardId\":\"board\"}\n\n" }.joined()
                + "event: board-change\ndata: {\"boardId\":\"other\"}\n\n"
                + "data: {\"sessionId\":\"board\",\"revision\":\"r\"}\n\n"
            client?.urlProtocol(self, didLoad: Data(burst.utf8))
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 1.5) {
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() {}
}

/// `SSEClient` builds its session from `URLSessionConfiguration.default`, which
/// `URLProtocol.registerClass` does not reach: put the stub in it.
private extension URLSessionConfiguration {
    @objc class func stubbedDefault() -> URLSessionConfiguration {
        let configuration = stubbedDefault()
        configuration.protocolClasses = [BoardChangesBackend.self]
        return configuration
    }
}

/// An open Board reads again when the team's changes name it, once for a burst of them, and when
/// the stream comes back after a drop; a backend without the stream ends the wakes.
@main
enum TeamChangesTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(BoardChangesBackend.self)
        let original = class_getClassMethod(URLSessionConfiguration.self, NSSelectorFromString("defaultSessionConfiguration"))!
        let stubbed = class_getClassMethod(URLSessionConfiguration.self, #selector(URLSessionConfiguration.stubbedDefault))!
        method_exchangeImplementations(original, stubbed)

        var reads: [ContinuousClock.Instant] = []
        let reading = Task {
            for await _ in TeamChanges.wakes(token: "token", teamId: "team", matching: TeamChanges.names(board: "board")) {
                reads.append(.now)
                // A read takes a while; changes during it wait as one more read.
                try? await Task.sleep(for: .milliseconds(300))
            }
        }
        // Past the burst at 0.5 s, the drop at 1.5 s and the reconnect a second later.
        try? await Task.sleep(for: .milliseconds(4_000))
        reading.cancel()

        guard let pushedAt = BoardChangesBackend.pushedAt else { return check(false, "The changes were never pushed") }
        check(BoardChangesBackend.streams >= 2, "The stream was not followed again after it dropped: \(BoardChangesBackend.streams) opens")
        let first = reads.first { $0 >= pushedAt }
        check(first != nil && first! - pushedAt < .milliseconds(500), "The Board was not read at once after its change: \(reads.count) reads")
        // One for each open and at most two for the burst: five changes, not five reads.
        check((3...4).contains(reads.count), "Two opens and a burst of five changes made \(reads.count) reads")
        check(reads.contains { $0 - pushedAt > .milliseconds(1_500) }, "The Board was not read again when the stream came back")

        let started = ContinuousClock.now
        for await _ in TeamChanges.wakes(token: "token", teamId: "gone", matching: TeamChanges.names(board: "board")) {
            check(false, "A backend without the stream woke the Board")
        }
        check(ContinuousClock.now - started < .seconds(2), "A backend without the stream did not end the wakes")
        print("Team changes passed")
    }
}
