import Foundation
import Testing
@testable import nuphos_ios

/// A Bot's update_self call is a card showing what it changed (#5953).
struct SettingsChangeCardTests {
    private static let changes = #"{"updated":["title"],"changes":{"name":{"from":"Helper","to":"Release Helper"},"instructions":{"from":"a","to":"b"}}}"#

    private static func part(_ output: JSONValue?, name: String = "update_self", state: ChatPart.ToolPart.State = .outputAvailable) -> ChatPart.ToolPart {
        ChatPart.ToolPart(toolCallId: "u", toolName: name, isDynamic: false, state: state, output: output)
    }

    private static func json(_ text: String) -> JSONValue { try! JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) }

    @Test static func aSettingsChangeIsACard() {
        let expected = ToolCard.settingsChange(id: "u", changes: [
            .init(field: .name, from: "Helper", to: "Release Helper"), .init(field: .instructions, from: "a", to: "b"),
        ])
        #expect(ToolCard(part(json(changes))) == expected)
        // JSON text and MCP text content carry the same result.
        #expect(ToolCard(part(.string(changes))) == expected)
        #expect(ToolCard(part(.array([.object(["type": .string("text"), "text": .string(changes)])]))) == expected)
        #expect(ToolCard(part(json(changes), name: "mcp__nuphos-tools__update_self")) == expected)
    }

    @Test static func aCallThatChangedNothingStaysAToolRow() {
        #expect(ToolCard(part(json(#"{"updated":[],"changes":{}}"#))) == nil)
        #expect(ToolCard(part(nil)) == nil)
        #expect(ToolCard(part(json(changes), state: .outputError)) == nil)
        #expect(ToolCard(part(json(changes), name: "my_update_self_x")) == nil)
    }

    @Test static func theDiffMarksKeptRemovedAndAddedLines() {
        #expect(DiffLine.between("Be brief.\nWatch CI.\nReply in English.", "Be brief.\nWatch CI and releases.\nReply in English.") == [
            .init(kind: .same, text: "Be brief."), .init(kind: .removed, text: "Watch CI."),
            .init(kind: .added, text: "Watch CI and releases."), .init(kind: .same, text: "Reply in English."),
        ])
        #expect(DiffLine.between("", "a\nb") == [.init(kind: .added, text: "a"), .init(kind: .added, text: "b")])
        #expect(DiffLine.between("a\r\nb", "a\nb") == [.init(kind: .same, text: "a"), .init(kind: .same, text: "b")])
        let huge = DiffLine.between((1...401).map { "o\($0)" }.joined(separator: "\n"), "n")
        #expect(huge.count == 402 && huge.filter { $0.kind == .removed }.count == 401)
    }

    @Test static func aSettingsChangeStaysOutOfAToolRun() {
        let changed = ChatPart.tool(part(json(changes)))
        let nothing = ChatPart.tool(part(json(#"{"updated":[],"changes":{}}"#)))
        #expect(ToolRuns.segments([changed]) == [.part(0)])
        #expect(ToolRuns.segments([nothing]) == [.run([0])])
    }
}
