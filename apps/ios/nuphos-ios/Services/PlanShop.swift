import StoreKit
import SwiftUI

/// A team plan: one auto-renewing monthly App Store subscription each, priced by the App Store.
/// To buy one in a debug run, choose `apps/ios/Nuphos.storekit` as the Run scheme's StoreKit configuration.
struct TeamPlan: Identifiable {
    let id: String
    let name: String
    let detail: LocalizedStringKey
    /// The team's vCPU limit on this plan, the same on every platform.
    let vcpus: Int

    static let all = [
        TeamPlan(id: "ai.nuphos.ios.plan.starter.monthly", name: "Starter", detail: "4 vCPU computer", vcpus: 4),
        TeamPlan(id: "ai.nuphos.ios.plan.pro.monthly", name: "Pro", detail: "8 + 4 vCPU computers", vcpus: 12),
        TeamPlan(id: "ai.nuphos.ios.plan.scale.monthly", name: "Scale", detail: "3 × 8 vCPU computers", vcpus: 24),
    ]
    static let recommended = all[1]
}

/// The App Store side of the paywall: prices, a purchase and a restore.
@Observable
final class PlanShop {
    /// `purchased` carries the App Store transaction ID, nil in a UI test.
    enum Outcome { case purchased(UInt64?), cancelled, pending }

    /// Each plan's price as the App Store shows it, by product ID; empty until all are known.
    private(set) var prices: [String: String] = [:]
    private var products: [String: Product] = [:]

    func loadPrices() async throws {
        #if DEBUG
        if let preview = PreviewStore.current {
            if let prices = preview.prices { self.prices = prices } else { try await Task.sleep(for: .seconds(3600)) }
            return
        }
        #endif
        let found = try await Product.products(for: TeamPlan.all.map(\.id))
        guard found.count == TeamPlan.all.count else { throw StoreKitError.notAvailableInStorefront }
        products = Dictionary(uniqueKeysWithValues: found.map { ($0.id, $0) })
        prices = products.mapValues(\.displayPrice)
    }

    /// Buys plan `id` for the team, whose token Apple signs into the transaction so billing
    /// knows which team it is for.
    func purchase(_ id: String, for teamId: String) async throws -> Outcome {
        #if DEBUG
        if let preview = PreviewStore.current {
            switch preview.purchase {
            case "waiting": try await Task.sleep(for: .seconds(3600)); return .pending
            case "cancelled": return .cancelled
            case "failed": throw StoreKitError.networkError(URLError(.notConnectedToInternet))
            default: return .purchased(nil)
            }
        }
        #endif
        guard let product = products[id] else { throw StoreKitError.notAvailableInStorefront }
        let options: Set<Product.PurchaseOption> = Self.token(teamId).map { [.appAccountToken($0)] } ?? []
        switch try await product.purchase(options: options) {
        case .success(let result):
            let transaction = try result.payloadValue
            await transaction.finish()
            return .purchased(transaction.id)
        case .pending: return .pending
        case .userCancelled: return .cancelled
        @unknown default: return .cancelled
        }
    }

    /// The plan this Apple ID already pays for and its transaction ID, once the App Store is
    /// asked again; nil for none.
    func restore() async throws -> (plan: String, transaction: UInt64?)? {
        #if DEBUG
        if let preview = PreviewStore.current { return preview.restore.map { ($0, nil) } }
        #endif
        try await AppStore.sync()
        for await case .verified(let transaction) in Transaction.currentEntitlements
        where TeamPlan.all.contains(where: { $0.id == transaction.productID }) {
            return (transaction.productID, transaction.id)
        }
        return nil
    }

    /// Tells billing about a transaction so the plan applies now rather than when the App
    /// Store's notification arrives. Best effort: that notification applies it either way.
    static func report(_ transaction: UInt64, billing: URL, teamId: String, token: String) async {
        var request = URLRequest(url: billing.appending(path: "teams/\(teamId)/apple/transactions"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(["transactionId": String(transaction)])
        _ = try? await URLSession.shared.data(for: request)
    }

    /// The team's ID as a UUID: its 24 hex digits, then zeros.
    static func token(_ teamId: String) -> UUID? {
        guard teamId.count == 24 else { return nil }
        let hex = Array(teamId + "00000000")
        let groups = [0..<8, 8..<12, 12..<16, 16..<20, 20..<32].map { String(hex[$0]) }
        return UUID(uuidString: groups.joined(separator: "-"))
    }
}

#if DEBUG
/// UI tests stand in for the App Store with `NUPHOS_PREVIEW_STORE`, a JSON object: `prices` by
/// product ID (none keeps them loading), `purchase` as `waiting`, `cancelled` or `failed` (else
/// bought), and `restore`, the product ID a restore finds.
private struct PreviewStore: Decodable {
    let prices: [String: String]?
    let purchase: String?
    let restore: String?

    static let current = ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_STORE"]
        .flatMap { try? JSONDecoder().decode(PreviewStore.self, from: Data($0.utf8)) }
}
#endif
