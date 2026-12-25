#if canImport(UIKit)
import Testing
import UIKit
@testable import nuphos_ios

enum ReadAloudActionTests {
    /// The entry was built as Stop reading; the reading then ends (it gave up
    /// waiting for slow voices, or reached the end) before the tap. The tap
    /// must not start the reply again.
    @MainActor @Test static func stopTapAfterTheReadingEndedDoesNotRestart() {
        var reading = true
        var performed: [Bool] = []
        let action = ReadAloudAction(isReading: { reading }) { performed.append($0) }

        let entry = action.menuAction()
        #expect(entry.title == "Stop reading")
        reading = false
        entry.performWithSender(nil, target: nil)

        #expect(performed == [true], "the tap was decided again after the reading ended")
    }

    @MainActor @Test static func readTapStartsReading() {
        var performed: [Bool] = []
        let action = ReadAloudAction(isReading: { false }) { performed.append($0) }

        let entry = action.menuAction()
        #expect(entry.title == "Read aloud")
        entry.performWithSender(nil, target: nil)

        #expect(performed == [false])
    }
}
#endif
