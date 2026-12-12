import Foundation
import SwiftUI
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

    /// A finished row shows its own check, so the header adds none: a card
    /// with one row done drew one check in the header and one on the row (#6539).
    @MainActor @Test static func headerRepeatsNoCheck() {
        func drawn(_ phases: [TurnActivityAttributes.Phase]) -> CGFloat {
            let sessions = phases.map { TurnActivityAttributes.Session(id: "s", teamId: "t", title: "", phase: $0) }
            let card = TurnActivityAttributes.ContentState(sessions: sessions, more: 0, active: phases.filter(\.isActive).count)
            return ImageRenderer(content: TurnCardStatus(card: card)).uiImage?.size.width ?? 0
        }
        #expect(drawn([.running]) > 0)
        #expect(drawn([.done]) == 0)
        #expect(drawn([.done, .stopped]) == 0)
    }
}
