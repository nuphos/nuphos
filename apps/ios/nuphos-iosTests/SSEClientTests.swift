import Foundation
import Testing
@testable import nuphos_ios

enum SSEClientTests {
    @Test(.timeLimit(.minutes(1))) static func run() async {
        await closesARejectedResponse()
        await readsAQueuedReply()
        print("SSE client passed")
    }

    /// Answers 200 with a body that is not an event stream and never ends,
    /// like a server holding the connection open.
    final class HeldOpen: URLProtocol {
        nonisolated(unsafe) static var stopped = false

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

        override func startLoading() {
            let response = HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "text/plain"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            // Over 512 bytes: URLSession holds a text/plain response back
            // until it has that much to sniff.
            client?.urlProtocol(self, didLoad: Data(String(repeating: "still sending\n", count: 100).utf8))
        }

        override func stopLoading() { HeldOpen.stopped = true }
    }

    /// The server's reply to a message it queued behind another turn.
    final class Queued: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

        override func startLoading() {
            let response = HTTPURLResponse(
                url: request.url!, statusCode: 202, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"status":"queued","streamId":"s"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }

        override func stopLoading() {}
    }

    /// A queued message is not a failure: reading the 202 as a broken stream
    /// is what made the app retry, or give up on, a message the server held.
    private static func readsAQueuedReply() async {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Queued.self]
        let request = URLRequest(url: URL(string: "https://example.invalid/sse")!)
        var failure: Error?
        do { for try await _ in SSEClient.events(for: request, configuration: configuration) {} } catch { failure = error }
        guard case SSEClient.Failure.queued? = failure else {
            Issue.record("expected queued, got \(String(describing: failure))")
            return
        }
    }

    /// A response rejected before its body is read must close the connection
    /// with it, not leave it filling a buffer nobody reads.
    private static func closesARejectedResponse() async {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [HeldOpen.self]
        let request = URLRequest(url: URL(string: "https://example.invalid/sse")!)
        var failure: Error?
        do { for try await _ in SSEClient.events(for: request, configuration: configuration) {} } catch { failure = error }
        guard case SSEClient.Failure.notEventStream? = failure else {
            Issue.record("expected notEventStream, got \(String(describing: failure))")
            return
        }
        let deadline = Date().addingTimeInterval(2)
        while !HeldOpen.stopped, Date() < deadline { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(HeldOpen.stopped, "a rejected response must cancel its connection")
    }
}
