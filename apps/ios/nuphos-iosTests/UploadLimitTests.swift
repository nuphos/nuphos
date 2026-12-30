import Foundation
import Testing
@testable import nuphos_ios

enum UploadLimitTests {
    /// The limit is 100 MiB (100 × 1024 × 1024 bytes), as the backend and Android
    /// have it, so the message names the same unit.
    @Test static func run() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("upload-limit-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        // A sparse file: its size is past the limit without writing 100 MiB.
        let url = dir.appendingPathComponent("report.pdf")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: 100 * 1024 * 1024 + 1)
        try handle.close()

        let attachment = ComposerAttachment(name: "report.pdf", kind: .file(url))
        do {
            _ = try await WorkspaceAPI.upload(token: "token", team: "team", attachments: [attachment], progress: Progress())
            Issue.record("a file one byte past the limit was let through")
        } catch {
            #expect(error.localizedDescription == "Choose files between 1 byte and 100 MiB.")
        }
    }
}
