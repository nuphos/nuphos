import Foundation
import Testing
@testable import nuphos_ios

/// The link Save downloads: a bad answer fails, and the
/// copy's name carries a type Photos can read even when the link has none.
enum MediaSaveTests {
    @Test(.timeLimit(.minutes(1))) static func run() async throws {
        let counted = Counted()
        let png = try await DownloadProgress.fetch(URL(string: "https://store.invalid/png/_reply-images/abc")!, session: session) { done, _ in counted.done = done }
        defer { try? FileManager.default.removeItem(at: png) }
        #expect(png.pathExtension == "png")
        #expect(try Data(contentsOf: png) == Data("png".utf8))
        #expect(counted.done == 3, "the bytes received are reported")

        for status in ["404", "500"] {
            await #expect(throws: URLError.self) {
                try await DownloadProgress.fetch(URL(string: "https://store.invalid/\(status)/clip.mp4")!, session: session) { _, _ in }
            }
        }
        print("Media save download passed")
    }

    final class Counted: @unchecked Sendable { var done: Int64 = 0 }

    /// Answers `/<status>/…` with that status and `/png/…` with a PNG type.
    final class Store: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let kind = request.url!.pathComponents[1]
            let status = Int(kind) ?? 200
            let type = kind == "png" ? ["Content-Type": "image/png"] : [:]
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: type)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(kind.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Store.self]
        return URLSession(configuration: configuration)
    }()
}
