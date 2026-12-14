import Foundation
import StoreKit
import StoreKitTest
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

    /// A real purchase in StoreKit's local test environment, from the products in `Nuphos.storekit`.
    @Test static func purchase() async throws {
        let config = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Nuphos.storekit")
        let session = try SKTestSession(contentsOf: config)
        session.disableDialogs = true
        session.clearTransactions()
        defer { session.clearTransactions() }
        let shop = PlanShop()
        try await shop.loadPrices()
        #expect(shop.prices.count == TeamPlan.all.count)

        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        let outcome = try await shop.purchase("ai.nuphos.ios.plan.pro.monthly", for: team)
        guard case .purchased(let id) = outcome else {
            Issue.record("Not bought: \(outcome)")
            return
        }
        // Apple signs the team's token in, and the transaction stays unfinished, delivered again
        // at every launch, until billing has answered.
        let pending = await unfinished()
        let bought = try #require(pending.first { $0.id == id })
        #expect(bought.appAccountToken.flatMap(PlanShop.team) == team)
        #expect(try await shop.restore()?.transaction == id)

        // The Apple ID now pays for this team, so another team buys nothing with it.
        let other = try await shop.purchase("ai.nuphos.ios.plan.scale.monthly", for: "64b5f1c2e4b0a1d2c3e4f5a7")
        guard case .otherTeam = other else {
            Issue.record("Bought for another team: \(other)")
            return
        }

        await bought.finish()
        let left = await unfinished()
        #expect(!left.contains { $0.id == id })
        print("Plan shop purchase passed")
    }

    private static func unfinished() async -> [StoreKit.Transaction] {
        var found: [StoreKit.Transaction] = []
        for await case .verified(let transaction) in StoreKit.Transaction.unfinished { found.append(transaction) }
        return found
    }
}
