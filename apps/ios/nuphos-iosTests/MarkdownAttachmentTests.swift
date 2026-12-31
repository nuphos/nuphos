import Foundation
import Testing
@testable import nuphos_ios

struct MarkdownAttachmentTests {
    @Test func routing() {
        func accepts(_ name: String, type: String? = nil) -> Bool {
            MarkdownAttachment.accepts(.init(id: "test", fileName: name, contentType: type, status: "ready", downloadUrl: nil))
        }
        #expect(accepts("文件.MD"))
        #expect(!accepts("file.md.txt"))
        #expect(!accepts("video.md", type: "video/mp4"))
        for uri in ["https://example.invalid", "http://example.invalid/guide#part"] {
            #expect(MarkdownAttachment.webLink(URL(string: uri)!))
        }
        for uri in ["file:///tmp/file", "javascript:void(0)", "data:text/plain,test", "nuphos://thread/example", "relative"] {
            #expect(!MarkdownAttachment.webLink(URL(string: uri)!))
        }
    }

    @Test func readOnly() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        #expect(throws: (any Error).self) { try MarkdownAttachment.read(url) }
        for count in [0, MarkdownAttachment.limit, MarkdownAttachment.limit + 1] {
            let data = Data(repeating: 65, count: count)
            try data.write(to: url)
            let result = try MarkdownAttachment.read(url)
            #expect(result?.utf8.count == (count > MarkdownAttachment.limit ? nil : count))
            #expect(try Data(contentsOf: url) == data)
        }
        try Data([255]).write(to: url)
        #expect(try MarkdownAttachment.read(url) == nil)
    }
}
