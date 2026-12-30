import Foundation
import UniformTypeIdentifiers

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

private func file(_ attachment: ComposerAttachment?) -> URL? {
    guard case .file(let url) = attachment?.kind else { return nil }
    return url
}

/// Files picked or pasted into the composer are dropped with the downloaded copies.
@main
enum LocalFilesTests {
    @MainActor
    static func main() async throws {
        let source = FileManager.default.temporaryDirectory.appending(path: "local-files-tests-\(UUID().uuidString).pdf")
        try Data("%PDF-1.4".utf8).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }

        let provider = NSItemProvider()
        provider.registerDataRepresentation(for: .pdf, visibility: .all) { done in
            done(Data("%PDF-1.4".utf8), nil)
            return nil
        }
        let files = ["picked": file(ComposerAttachment.load(fileURL: source)), "pasted": file(await ComposerAttachment.load(pasted: provider))]
        for (name, url) in files {
            check(url.map { (try? Data(contentsOf: $0)) == Data("%PDF-1.4".utf8) } == true, "The \(name) file was not copied")
        }
        TransferFiles.clear()
        for (name, url) in files.sorted(by: { $0.key > $1.key }) {
            check(!FileManager.default.fileExists(atPath: url!.path), "The \(name) file's copy was left after the copies were dropped")
        }
        check(FileManager.default.fileExists(atPath: source.path), "The picked file itself was deleted")
        print("Local files passed")
    }
}
