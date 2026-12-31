import Testing
import UIKit
@testable import MarkdownView
@testable import nuphos_ios

/// A file opened once opens again from disk: no re-signed link, no download,
/// so the viewer shows no spinner. Links change on every read, as the store's do.
enum TransferFilesTests {
    @Test(.timeLimit(.minutes(1))) static func run() async {
        await reopensFromDiskWithoutTheNetwork()
        await fetchesOnlyWhatIsMissing()
        await opensACopyOffline()
        await clearingDropsADownloadUnderWay()
        keepsTheCopiesBounded()
        await clearsAnExportedFile()
        clearsTheTemporaryFolder()
        print("Transfer file cache passed")
    }

    /// Counts every request and answers it with the file's id.
    final class Store: URLProtocol {
        nonisolated(unsafe) static var requests: [String] = []
        /// Runs while a download is under way, before its answer.
        nonisolated(unsafe) static var beforeAnswer: (() -> Void)?
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            Store.requests.append(request.url!.path)
            Store.beforeAnswer?()
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(request.url!.path.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private final class Links: @unchecked Sendable {
        var reads = 0
        var failing = false
        let files: [TransferDownloadGroup.File]
        init(_ files: [TransferDownloadGroup.File]) { self.files = files }
        /// Signs every file anew, as the store does on each read.
        func read() throws -> [TransferDownloadGroup.File] {
            reads += 1
            if failing { throw URLError(.notConnectedToInternet) }
            return files.map { .init(id: $0.id, fileName: $0.fileName, contentType: nil, status: "ready",
                                     downloadUrl: "https://store.invalid/\($0.id)?signature=\(reads)") }
        }
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Store.self]
        return URLSession(configuration: configuration)
    }()

    private static func file(_ id: String, _ name: String) -> TransferDownloadGroup.File {
        .init(id: id, fileName: name, contentType: nil, status: "ready", downloadUrl: nil)
    }

    private static func root() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "transfer-files-\(UUID().uuidString)")
    }

    private static func open(_ wanted: [TransferDownloadGroup.File], _ tapped: TransferDownloadGroup.File,
                             _ links: Links, _ root: URL) async -> [String: URL] {
        do {
            return try await TransferFiles.localCopies(of: wanted, tapped: tapped, links: { try links.read() }, root: root, session: session)
        } catch {
            Issue.record("open failed: \(error)")
            return [:]
        }
    }

    private static func reopensFromDiskWithoutTheNetwork() async {
        let root = root()
        let a = file("img-a", "a.png"), b = file("img-b", "b.png"), pdf = file("doc", "report.pdf")
        let links = Links([a, b, pdf])
        Store.requests = []

        let first = await open([a, b], a, links, root)
        #expect(links.reads == 1 && Store.requests.count == 2, "the first open fetches the group's images")
        let again = await open([a, b], a, links, root)
        #expect(links.reads == 1 && Store.requests.count == 2, "a second image open makes no request")
        #expect(again == first && (try? String(contentsOf: again["img-a"]!, encoding: .utf8)) == "/img-a")

        _ = await open([pdf], pdf, links, root)
        #expect(links.reads == 2 && Store.requests.count == 3, "the first PDF open fetches it")
        _ = await open([pdf], pdf, links, root)
        #expect(links.reads == 2 && Store.requests.count == 3, "a second PDF open makes no request")

        TransferFiles.clear([root])
        _ = await open([pdf], pdf, links, root)
        #expect(links.reads == 3 && Store.requests.count == 4, "after sign-out clears the copies, a file is fetched again")
    }

    private static func fetchesOnlyWhatIsMissing() async {
        let root = root()
        let a = file("img-a", "a.png"), b = file("img-b", "b.png")
        let links = Links([a, b])
        _ = await open([a], a, links, root)
        Store.requests = []
        let locals = await open([a, b], a, links, root)
        #expect(Store.requests == ["/img-b"] && locals.count == 2, "only the missing image is fetched")
    }

    private static func opensACopyOffline() async {
        let root = root()
        let a = file("img-a", "a.png"), b = file("img-b", "b.png")
        let links = Links([a, b])
        _ = await open([a], a, links, root)
        links.failing = true
        let locals = await open([a, b], a, links, root)
        #expect(locals.keys.sorted() == ["img-a"], "a copy on disk opens without fresh links")
        do {
            _ = try await TransferFiles.localCopies(of: [b], tapped: b, links: { try links.read() }, root: root, session: session)
            Issue.record("an uncached file cannot open offline")
        } catch let error as URLError {
            #expect(error.code == .notConnectedToInternet, "an uncached file offline reports the network error, got \(error.code)")
        } catch { Issue.record("unexpected \(error)") }
    }

    private static func clearingDropsADownloadUnderWay() async {
        let root = root()
        let a = file("img-a", "a.png")
        let links = Links([a])
        Store.beforeAnswer = { TransferFiles.clear([root]) }
        let late = try? await TransferFiles.localCopies(of: [a], tapped: a, links: { try links.read() }, root: root, session: session)
        Store.beforeAnswer = nil
        #expect(late == nil && !FileManager.default.fileExists(atPath: root.path), "a download that ends after the copies were cleared leaves none")
        let locals = await open([a], a, links, root)
        #expect(locals.count == 1, "the file downloads again after that")
    }

    private static func keepsTheCopiesBounded() {
        let root = root()
        for (i, id) in ["old", "mid", "new"].enumerated() {
            let dir = root.appending(path: id)
            try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appending(path: "f")
            try! Data(count: 8192).write(to: url)
            try! FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: Double(i))], ofItemAtPath: url.path)
        }
        TransferFiles.trim(root, keeping: ["old"], limit: 10_000)
        let left = (try? FileManager.default.contentsOfDirectory(atPath: root.path).sorted()) ?? []
        #expect(left == ["new", "old"], "the oldest copies go, except ones being shown: \(left)")
    }
    @MainActor private static func clearsAnExportedFile() {
        let name = "\(UUID().uuidString).csv"
        let screen = UIViewController()
        FileExporter.export(Data("a,b".utf8), fileName: name, from: screen.view)
        #expect(inTemporaryFolder(name), "an export writes a file for the picker")
        TransferFiles.clear()
        #expect(!inTemporaryFolder(name), "an exported file is cleared with the other copies")
    }

    /// Copies kept directly in the temporary folder go too; any other file there stays.
    private static func clearsTheTemporaryFolder() {
        let id = UUID().uuidString
        let dropped = ["\(id).pdf", id, "sent-photos/\(id).jpg", "MarkdownViewExport/\(id).csv"]
        let kept = "other-\(id).txt"
        for path in dropped + [kept] {
            let url = FileManager.default.temporaryDirectory.appending(path: path)
            try! FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try! Data("a".utf8).write(to: url)
        }
        defer { try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appending(path: kept)) }
        TransferFiles.clear()
        let left = (dropped + [kept]).filter {
            FileManager.default.fileExists(atPath: FileManager.default.temporaryDirectory.appending(path: $0).path)
        }
        #expect(left == [kept], "left in the temporary folder: \(left)")
    }

    private static func inTemporaryFolder(_ name: String) -> Bool {
        let paths = FileManager.default.enumerator(atPath: FileManager.default.temporaryDirectory.path)
        return paths?.contains { ($0 as? String)?.hasSuffix(name) == true } == true
    }
}
