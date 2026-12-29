import Foundation
import Testing
@testable import nuphos_ios

/// A Bot photo upload is the raw image in a PUT, as Desktop and Android send it.
enum BotPhotoUploadTests {
    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var request: URLRequest?
        nonisolated(unsafe) static var body = Data()
        override class func canInit(with request: URLRequest) -> Bool { request.url?.path.contains("bot-photo-upload-test") == true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            Self.request = request
            // A URL protocol sees an upload's body as a stream.
            if let stream = request.httpBodyStream {
                stream.open()
                defer { stream.close() }
                var buffer = [UInt8](repeating: 0, count: 1024)
                while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { Self.body.append(buffer, count: count) }
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"avatar":"https://example.invalid/photo.webp"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    @Test @MainActor static func uploadsTheRawImage() async throws {
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }
        let image = Data([0xFF, 0xD8, 0xFF, 0xD9])
        let avatar = try await AgentChatAPI.uploadAvatar(token: "test", teamId: "team", sessionId: "bot-photo-upload-test", image: image)
        let request = try #require(Backend.request)
        #expect(avatar == "https://example.invalid/photo.webp")
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.path.hasSuffix("/agent/conversations/bot-photo-upload-test/avatar/image") == true)
        #expect(request.url?.query == "teamId=team")
        #expect(request.value(forHTTPHeaderField: "content-type") == "application/octet-stream")
        #expect(Backend.body == image)
    }
}
