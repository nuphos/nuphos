import Foundation
import Testing
@testable import nuphos_ios

/// The objects a chat names: a first read that fails shows them as unavailable and waits 30 s like any
/// other, one the answer leaves out reads as unavailable, and a later failed read keeps what was read.
enum ChannelEntitiesTests {
    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var fail = false
        nonisolated(unsafe) static var reads = 0
        override class func canInit(with request: URLRequest) -> Bool { request.url?.path.contains("entity-test") == true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            var status = 200
            var body = #"{"agents":[]}"#
            if url.path.hasSuffix("/entity-refs/resolve") {
                Self.reads += 1
                // As a backend from before the route answers.
                if Self.fail {
                    status = 404
                    body = #"{"error":{"message":"Not found"}}"#
                } else {
                    body = #"{"refs":[{"kind":"todo","id":"t1","accessible":true,"title":"t1","status":"open"},"# +
                        #"{"kind":"trigger","id":"tr1","accessible":true,"title":"tr1","status":"active"}]}"#
                }
            } else if url.path.hasSuffix("/entity-test-chat") {
                body = Self.detail
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}

        static let detail = """
        {"sessionId":"entity-test-chat","kind":"channel","title":"Launch","messagesFirstIndex":0,"messageCount":2,
         "transcriptUpdatedAt":"2026-11-03T09:21:00.000Z","isOwner":true,"readOnly":false,"timelineEvents":[],"messages":[
         {"id":"m1","role":"user","createdAt":"2026-11-03T09:20:00.000Z",
          "metadata":{"version":1,"sender":{"type":"agent","id":"a1","displayName":"Ops"},"sentAt":"2026-11-03T09:20:00.000Z"},
          "parts":[{"type":"entity-ref","kind":"trigger","id":"tr1"},{"type":"entity-ref","kind":"decision","id":"d1"}]},
         {"id":"m2","role":"user","createdAt":"2026-11-03T09:21:00.000Z",
          "metadata":{"version":1,"sender":{"type":"user","id":"u1","displayName":"Ann"},"sentAt":"2026-11-03T09:21:00.000Z"},
          "parts":[{"type":"text","text":"See [the notes](nuphos://todo/t1)."}]}]}
        """
    }

    @Test @MainActor static func run() async {
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }
        let session = ChannelSession(token: "test", teamId: "entity-test-team", channelId: "entity-test-chat", title: "Launch")
        let todo = EntityRef(kind: .todo, id: "t1"), decision = EntityRef(kind: .decision, id: "d1")

        // A first read that fails shows each as unavailable, and is read again only after 30 s.
        Backend.fail = true
        await session.refresh(force: true)
        #expect(session.stored.count == 2)
        #expect(session.entities[todo] == .unavailable(todo))
        await session.refresh()
        #expect(Backend.reads == 1)

        Backend.fail = false
        session.entitiesRead = .now - .seconds(31)
        await session.refresh()
        #expect(session.entities[todo]?.title == "t1")
        // One the answer leaves out reads as unavailable, saying nothing about why.
        #expect(session.entities[decision] == .unavailable(decision))

        // A failed read keeps what was read.
        Backend.fail = true
        session.entitiesRead = .now - .seconds(31)
        await session.refresh()
        #expect(Backend.reads == 3)
        #expect(session.entities[todo]?.title == "t1")
        print("Channel entities passed")
    }
}
