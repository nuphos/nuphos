import Foundation
import Testing
@testable import nuphos_ios

@MainActor
enum PlanShopTests {
    /// Billing reads the team back from the token Apple signs into a transaction, so the mapping
    /// can't change once a plan is sold.
    @Test static func run() {
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        let token = PlanShop.token(team)
        #expect(token == UUID(uuidString: "64b5f1c2-e4b0-a1d2-c3e4-f5a600000000"))
        #expect(token.flatMap(PlanShop.team) == team)
        #expect(PlanShop.token("64b5f1c2e4b0a1d2c3e4f5") == nil)
        #expect(PlanShop.token("not a team id at all!!!!") == nil)
        #expect(PlanShop.team(UUID(uuidString: "64b5f1c2-e4b0-a1d2-c3e4-f5a6f5a6f5a6")!) == nil)
        print("Plan shop passed")
    }
}
