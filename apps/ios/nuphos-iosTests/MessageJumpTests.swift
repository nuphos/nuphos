import Foundation
import Testing
@testable import nuphos_ios

/// Opening a conversation at a message: an older one is read back to, and one that is gone leaves
/// the conversation as it was.
@MainActor
@Suite(.serialized)
struct MessageJumpTests {
    /// A conversation of 1,200 messages, `m0` the oldest, read by its `tail`.
    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var tails: [Int] = []
        nonisolated(unsafe) static var failsOnce = false
        override class func canInit(with request: URLRequest) -> Bool { request.url?.path.contains("jump-test") == true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            var body: [String: Any] = ["agents": [Any]()]
            if url.lastPathComponent == "messages" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                let before = min(1_200, query?.first { $0.name == "before" }?.value.flatMap { Int($0) } ?? 0)
                guard query?.contains(URLQueryItem(name: "teamId", value: "team")) == true, before > 0, !Self.failsOnce else {
                    Self.failsOnce = false
                    client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
                    return
                }
                let first = max(0, before - 1_000)
                body = ["firstIndex": first, "messages": (first..<before).map(Self.message)]
            } else if url.lastPathComponent.hasPrefix("jump-test") {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                let tail = query?.first { $0.name == "tail" }?.value.flatMap { Int($0) } ?? 1_200
                Self.tails.append(tail)
                let first = max(0, 1_200 - tail)
                body = ["sessionId": url.lastPathComponent, "kind": url.lastPathComponent.hasSuffix("chat") ? "channel" : "agent",
                        "title": "Launch", "messagesFirstIndex": first, "messageCount": 1_200,
                        "transcriptUpdatedAt": "2026-11-03T09:21:00.000Z", "isOwner": true, "readOnly": false,
                        "timelineEvents": [Any](), "messages": (first..<1_200).map(Self.message)]
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: body))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}

        private static func message(_ index: Int) -> [String: Any] {
            let sentAt = "2026-11-03T09:20:00.000Z"
            return ["id": "m\(index)", "role": "user", "createdAt": sentAt,
                    "metadata": ["version": 1, "sender": ["type": "user", "id": "u1", "displayName": "Ann"], "sentAt": sentAt],
                    "parts": [["type": "text", "text": index == 7 ? TeamText.unreadable + "Cannot be read here" : "Message \(index)"]]]
        }
    }

    private func withBackend(_ body: () async -> Void) async {
        Backend.tails = []
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }
        await body()
    }

    @Test func aChatReadsBackToAnOlderPost() async {
        await withBackend {
            let chat = ChannelSession(token: "test", teamId: "team", channelId: "jump-test-a-chat", title: "Launch")
            await chat.refresh(force: true)
            #expect(chat.posts.first?.id == "m1000")
            await chat.loadBack(to: "m300")
            #expect(chat.posts.first?.id == "m200")
            // The next read keeps it.
            await chat.refresh(force: true)
            #expect(chat.posts.contains { $0.id == "m300" })
        }
    }

    @Test func aPostThatIsGoneLeavesTheChatAtItsUsualLength() async {
        await withBackend {
            let chat = ChannelSession(token: "test", teamId: "team", channelId: "jump-test-b-chat", title: "Launch")
            await chat.refresh(force: true)
            await chat.loadBack(to: "deleted")
            #expect(chat.loadError == nil)
            await chat.refresh(force: true)
            #expect(chat.posts.first?.id == "m1000")
        }
    }

    /// A phone reads back 1,000 messages at most.
    @Test func anOlderPostThanThatLeavesTheChatAtItsNewest() async {
        await withBackend {
            let chat = ChannelSession(token: "test", teamId: "team", channelId: "jump-test-c-chat", title: "Launch")
            await chat.refresh(force: true)
            await chat.loadBack(to: "m100")
            #expect(chat.loadError == nil)
            #expect(!chat.posts.contains { $0.id == "m100" })
            #expect(chat.posts.last?.id == "m1199")
            #expect((Backend.tails.max() ?? 0) <= 1_000)
        }
    }

    @Test func aSearchFindsAPostAnywhereInTheChat() async {
        await withBackend {
            let chat = ChannelSession(token: "test", teamId: "team", channelId: "jump-test-d-chat", title: "Launch")
            await chat.refresh(force: true)
            let search = ChannelSearch(token: "test", teamId: "team", channelId: "jump-test-d-chat")
            await search.match("message 11")
            #expect(!search.complete)
            await search.read()
            await search.match("message 11")
            #expect(search.complete)
            // Newest first, in any case.
            #expect(search.hits.map(\.id) == (1_100..<1_200).reversed().map { "m\($0)" } + (110..<120).reversed().map { "m\($0)" } + ["m11"])
            // One that did not decrypt is not searched, and the search says so.
            #expect(search.unreadable)
            await search.match("read here")
            #expect(search.hits.isEmpty)

            // The chat goes to an older one, with some before it and none missing after it.
            chat.showOlder(search.posts(around: "m110"))
            #expect(chat.posts.map(\.id) == (60..<1_200).map { "m\($0)" })
            // The next read keeps it.
            await chat.refresh(force: true)
            #expect(chat.posts.map(\.id) == (60..<1_200).map { "m\($0)" })
            // One already there changes nothing.
            chat.showOlder(search.posts(around: "m1150"))
            #expect(chat.posts.count == 1_140)
        }
    }

    @Test func aSearchThatFailsGoesOnFromThere() async {
        await withBackend {
            let search = ChannelSearch(token: "test", teamId: "team", channelId: "jump-test-e-chat")
            Backend.failsOnce = true
            await search.read()
            #expect(search.failed)
            await search.read()
            await search.match("Message 0")
            #expect(!search.failed)
            #expect(search.complete)
            #expect(search.hits.map(\.id) == ["m0"])
        }
    }

    @Test func aTaskOpensFarEnoughBackForItsMessage() async {
        await withBackend {
            let id = "jump-test-a-task"
            ChannelPostJump.shared.pending[id] = "m950"
            defer { ChannelPostJump.shared.pending[id] = nil }
            let task = ChatSession(token: "test", teamId: "team", sessionId: id)
            await task.load()
            #expect(task.has("m950"))
            // No further than it needs.
            #expect(!Backend.tails.contains(1_000))
        }
    }

    @Test func anOpenTaskReadsBackToAnOlderMessage() async {
        await withBackend {
            let task = ChatSession(token: "test", teamId: "team", sessionId: "jump-test-b-task")
            await task.load()
            #expect(!task.has("m300"))
            await task.loadBack(to: "m300")
            #expect(task.has("m300"))
            let shown = task.messages
            await task.loadBack(to: "deleted")
            #expect(task.messages == shown)
        }
    }

    @Test func aMessageIsFoundByTheRowThatShowsIt() {
        let rows: [ChatRow] = [.assistantText(id: "text.a1.0", messageId: "a1", text: "Done", streaming: false),
                               .assistantText(id: "text.a1.2", messageId: "a1", text: "More", streaming: false)]
        #expect(ChatRow.rowID(for: "a1", in: rows) == "text.a1.0")
        #expect(ChatRow.rowID(for: "gone", in: rows) == nil)
    }
}
