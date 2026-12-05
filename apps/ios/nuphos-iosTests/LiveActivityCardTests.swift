import Foundation
import Testing
@testable import nuphos_ios

enum LiveActivityCardTests {
    @Test static func run() {
        typealias Phase = TurnActivityAttributes.Phase
        func card(_ phases: [Phase], more: Int = 0) -> TurnActivityAttributes.ContentState {
            let sessions = phases.enumerated().map {
                TurnActivityAttributes.Session(id: "s\($0.offset)", teamId: "t", title: "", phase: $0.element)
            }
            return .init(sessions: sessions, more: more, active: phases.filter(\.isActive).count)
        }
        #expect(card([.done, .stopped]).finished)
        // An unreachable runtime is not done, even with nothing running.
        #expect(card([.done, .unavailable]).active == 0 && !card([.done, .unavailable]).finished)
        #expect(!card([.unavailable]).finished)
        #expect(!card([.running, .done]).finished && !card([.approval]).finished)
        // Rows past the shown ones are unknown here.
        #expect(!card([.done, .done, .done], more: 1).finished)
        // The mark follows the phone's app icon; a backend without it leaves it out.
        let decode = { (json: String) in
            try! JSONDecoder().decode(TurnActivityAttributes.ContentState.self, from: Data(json.utf8))
        }
        #expect(decode(#"{"sessions":[],"more":0,"active":0}"#).icon == nil)
        #expect(decode(#"{"sessions":[],"more":0,"active":0,"icon":"C2"}"#).icon == "C2")
        // The island's headline and tint count shown approvals apart from running.
        #expect(card([.approval, .running, .approval]).needsYou == 2)
        #expect(card([.running, .done]).needsYou == 0)
    }
}
