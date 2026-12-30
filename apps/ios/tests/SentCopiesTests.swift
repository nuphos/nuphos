import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// Takes one photo and its post, then answers with that post and its file group.
/// Every copy is dropped just before the request whose path contains `dropAt` is answered.
private final class Backend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var group = ""
    nonisolated(unsafe) static var postId = ""
    nonisolated(unsafe) static var dropAt: String?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        if let step = Self.dropAt, url.path.contains(step) {
            Self.dropAt = nil
            let drop = { @Sendable in MainActor.assumeIsolated { TransferFiles.clear() } }
            // URLSession may call this on the main thread.
            if Thread.isMainThread { drop() } else { DispatchQueue.main.sync(execute: drop) }
        }
        let body = if url.path.hasSuffix("/agents") {
            #"{"agents":[]}"#
        } else if url.path.hasSuffix("/file-transfers") {
            #"{"groupId":"\#(Self.group)","files":[{"relPath":"1-Photo.jpg","uploadUrl":"https://store.example/photo"}]}"#
        } else if url.path.hasSuffix("/finalize") {
            #"{"status":"ready"}"#
        } else if url.path.contains("/attachments/") {
            #"""
            {"groupId":"\#(Self.group)","createdAt":"2026-11-03T09:00:00.000Z","expiresAt":"2036-11-03T09:00:00.000Z",
             "files":[{"id":"\#(Self.group)-file","fileName":"Photo.jpg","contentType":"image/jpeg","status":"ready"}]}
            """#
        } else if url.path.hasSuffix("/chat") {
            #"""
            {"kind":"channel","messageCount":1,"transcriptUpdatedAt":"2026-11-03T09:00:00.000Z","timelineEvents":[],"waitingAnswers":[],"faces":[],
             "messages":[{"id":"\#(Self.postId)","role":"user",
               "parts":[{"type":"transfer-upload","groupId":"\#(Self.group)","status":"ready","files":[{"fileName":"Photo.jpg","size":5}]}],
               "metadata":{"version":1,"sentAt":"2026-11-03T09:00:00.000Z","sender":{"type":"user","id":"u1","displayName":"Ann"}}}]}
            """#
        } else {
            "{}"
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Sends a photo, and says whether the device kept it as the posted file's copy.
@MainActor
private func keepsCopy(_ group: String, dropAt: String?) async -> Bool {
    let chat = ChannelSession(token: "token", teamId: "team", channelId: "chat", title: "Chat")
    Backend.group = group
    Backend.dropAt = dropAt
    chat.send(ComposerSubmission(text: "", attachments: [ComposerAttachment(name: "Photo", kind: .image(Data("photo".utf8)))]))
    Backend.postId = chat.sending.first?.id ?? ""
    for _ in 0..<400 where !chat.sending.isEmpty { try? await Task.sleep(for: .milliseconds(25)) }
    check(chat.sendError == nil && chat.stored.map(\.id) == [Backend.postId], "\(group): the photo was not posted: \(chat.sendError ?? "no error")")
    check(Backend.dropAt == nil, "\(group): the copies were never dropped")
    guard let file = chat.files[group]?.first else { check(false, "\(group): the posted file was not read"); return false }
    return FileManager.default.fileExists(atPath: TransferFiles.path(file).path)
}

/// A file this device just sent stays on it as its copy, unless the copies were dropped since the send.
@main
enum SentCopiesTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        TransferFiles.clear()
        let kept = await keepsCopy("kept", dropAt: nil)
        check(kept, "A sent photo was not kept as its copy")
        let whileRead = await keepsCopy("while-read", dropAt: "/attachments/")
        check(!whileRead, "A copy landed after the copies were dropped while its file was read")
        let whileSent = await keepsCopy("while-sent", dropAt: "/finalize")
        check(!whileSent, "A copy landed after the copies were dropped while it was sent")
        TransferFiles.clear()
        print("Sent copies passed")
    }
}
