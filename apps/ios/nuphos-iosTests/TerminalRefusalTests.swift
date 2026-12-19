import Foundation
import Testing
@testable import nuphos_ios

/// What the phone says when the backend refuses a runtime terminal before it opens (#7625).
struct TerminalRefusalTests {
    @Test static func run() {
        // A current backend answers 404 for a computer not shared with you, the same as for a
        // conversation with no computer, so the 404 line covers both.
        #expect(TerminalSession.refusal(status: 404) == "This conversation has no computer you can open a terminal on.")
        // A 403 is another refusal, or a backend from before #7535. Neither means the computer is
        // not shared with you, so the line does not claim it.
        #expect(TerminalSession.refusal(status: 403) == "You can't open a terminal on this computer.")
        #expect(!TerminalSession.refusal(status: 403).contains("shared"))
        #expect(TerminalSession.refusal(status: 503) == "This conversation's computer is offline.")
        #expect(TerminalSession.refusal(status: nil) == "Could not connect to the runtime terminal.")
        #expect(TerminalSession.refusal(status: 500) == "Could not connect to the runtime terminal.")
        print("Terminal refusal passed")
    }
}
