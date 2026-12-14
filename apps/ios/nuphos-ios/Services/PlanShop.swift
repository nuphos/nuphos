import StoreKit
import SwiftUI

/// A team plan: one auto-renewing monthly App Store subscription each, priced by the App Store.
/// To buy one in a debug run, choose `apps/ios/Nuphos.storekit` as the Run scheme's StoreKit configuration.
struct TeamPlan: Identifiable {
    let id: String
    let name: String
    let detail: LocalizedStringKey

    static let all = [
        TeamPlan(id: "ai.nuphos.ios.plan.starter", name: "Starter", detail: "4 vCPU computer"),
        TeamPlan(id: "ai.nuphos.ios.plan.pro", name: "Pro", detail: "8 + 4 vCPU computers"),
        TeamPlan(id: "ai.nuphos.ios.plan.scale", name: "Scale", detail: "3 × 8 vCPU computers"),
    ]
    static let recommended = all[1]
}

/// The App Store side of the paywall: prices, a purchase and a restore.
@Observable
final class PlanShop {
    enum Outcome { case purchased, cancelled, pending }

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

    func purchase(_ id: String) async throws -> Outcome {
        #if DEBUG
        if let preview = PreviewStore.current {
            switch preview.purchase {
            case "waiting": try await Task.sleep(for: .seconds(3600)); return .pending
            case "cancelled": return .cancelled
            case "failed": throw StoreKitError.networkError(URLError(.notConnectedToInternet))
            default: return .purchased
            }
        }
        #endif
        guard let product = products[id] else { throw StoreKitError.notAvailableInStorefront }
        switch try await product.purchase() {
        case .success(let result):
            let transaction = try result.payloadValue
            await transaction.finish()
            return .purchased
        case .pending: return .pending
        case .userCancelled: return .cancelled
        @unknown default: return .cancelled
        }
    }

    /// The plan this Apple ID already pays for, once the App Store is asked again; nil for none.
    func restore() async throws -> String? {
        #if DEBUG
        if let preview = PreviewStore.current { return preview.restore }
        #endif
        try await AppStore.sync()
        for await case .verified(let transaction) in Transaction.currentEntitlements
        where TeamPlan.all.contains(where: { $0.id == transaction.productID }) {
            return transaction.productID
        }
        return nil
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
