import Foundation
import Testing
@testable import nuphos_ios

/// #8609: a running command's row under Background tasks shows what it prints now.
struct SummaryBackgroundWorkTests {
    private func delta(_ text: String, stream: String = "stdout", replace: Bool = false) -> JSONValue {
        .object(["type": .string("tool-output-delta"), "toolCallId": .string("live"), "stream": .string(stream),
                 "delta": .string(text), "replace": .bool(replace)])
    }

    @Test func liveOutputComesBeforeTheStoredOutput() throws {
        let snapshot = try JSONDecoder().decode(JSONValue.self, from: Data(#"""
        {"tools":[
          {"id":"live","terminal":{"status":"running","command":"npm test","output":"Stored"}},
          {"id":"quiet","terminal":{"status":"running","command":"sleep 60","output":"Stored"}},
          {"id":"over","terminal":{"status":"exited","command":"ls","output":"Stored"}}
        ]}
        """#.utf8))
        var live = LiveToolOutput()
        #expect(SummaryBackgroundWork.items(snapshot, live: live).map(\.output) == ["Stored", "Stored"])
        live.receive(delta("Printed"))
        #expect(SummaryBackgroundWork.items(snapshot, live: live).map(\.output) == ["Printed", "Stored"])
    }

    /// The same input and result as Android's test of this name.
    @Test func onlyTheNewestPartOfALongOutputIsKept() {
        var live = LiveToolOutput()
        func shown(_ text: String, replace: Bool = false) -> String {
            live.receive(delta(text, replace: replace))
            return live.text("live")
        }
        _ = shown(String(repeating: "好", count: 60_000))
        #expect(shown(String(repeating: "😀", count: 30_000)) == String(repeating: "好", count: 40_000) + String(repeating: "😀", count: 30_000))
        // Cut through an emoji: the half left over goes, and leaves room for one more.
        let kept = String(repeating: "中", count: 99_998)
        #expect(shown("😀中" + kept, replace: true) == "中" + kept)
        #expect(shown("a") == "中" + kept + "a")
        #expect(shown("b") == kept + "ab")
    }

    private func shown(_ output: String) -> (text: String, isCut: Bool) {
        let shown = SummaryBackgroundWork(id: "c", title: "npm test", output: output).shown
        return (String(shown.text), shown.isCut)
    }

    @Test func aRowShowsUpToSixThousandCharactersWhole() {
        for output in ["", "ok 1\n", String(repeating: "x", count: 6_000), String(repeating: "😀", count: 3_000)] {
            #expect(shown(output) == (output, false))
        }
    }

    @Test func aLongerOutputShowsItsEndAndSaysSo() {
        let end = String(repeating: "x", count: 6_000)
        #expect(shown("y" + end) == (end, true))
        #expect(shown(String(repeating: "y", count: 94_000) + end) == (end, true))
    }

    /// One the cut would go through is left out whole.
    @Test(arguments: ["😀", "👨‍👩‍👧", "🇹🇼", "e\u{301}"])
    func theCutNeverSplitsACharacter(_ character: String) {
        let room = 6_000 - character.utf16.count
        let fits = character + String(repeating: "x", count: room)
        #expect(shown("before" + fits) == (fits, true))
        let end = String(repeating: "x", count: room + 1)
        #expect(shown("before" + character + end) == (end, true))
        #expect(shown("before" + end + character) == (String(end.dropFirst()) + character, true))
    }

    @Test func aGrowingOutputKeepsShowingItsEnd() throws {
        let snapshot = try JSONDecoder().decode(JSONValue.self, from: Data(#"""
        {"tools":[{"id":"live","terminal":{"status":"running","command":"npm test"}}]}
        """#.utf8))
        var live = LiveToolOutput()
        var printed = ""
        for line in 1...80 {
            let text = "line \(line) ".padding(toLength: 99, withPad: ".", startingAt: 0) + "\n"
            printed += text
            live.receive(delta(text))
            let row = try #require(SummaryBackgroundWork.items(snapshot, live: live).first).shown
            #expect(row.text == printed.suffix(6_000))
            #expect(row.isCut == (line > 60))
        }
    }
}
