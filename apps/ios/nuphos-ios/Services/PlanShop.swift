import StoreKit
import SwiftUI

/// A team plan as billing sells it: one auto-renewing monthly App Store subscription each, priced
/// by the App Store. To buy one in a debug run, choose `apps/ios/Nuphos.storekit` as the Run
/// scheme's StoreKit configuration.
struct TeamPlan: Decodable, Identifiable {
    let appleProductId: String
    let name: String
    /// In the language the plans were asked for in.
    let detail: String
    /// The team's vCPU limit on this plan, the same on every platform.
    let vcpus: Int
    let recommended: Bool

    var id: String { appleProductId }

    /// Stand in, redacted, until billing has answered.
    static let placeholders = (1...3).map {
        TeamPlan(appleProductId: "\($0)", name: "Starter", detail: "4 vCPU computer", vcpus: 0, recommended: false)
    }
}

/// The plans billing sells, and the App Store side of the paywall: prices, a purchase and a
/// restore, each applied to the team by billing.
@Observable
final class PlanShop {
    /// `purchased` carries the App Store transaction ID; `otherTeam` means nothing was bought, as
    /// this Apple ID already pays for another team's plan.
    enum Outcome { case purchased(UInt64), cancelled, pending, otherTeam }
    /// What billing made of a transaction: it applied it, it is another team's, or it couldn't
    /// say, so the transaction stays unfinished and is delivered again at the next launch.
    enum Delivery { case applied, otherTeam, unconfirmed }

    /// Smallest first; empty until billing has answered.
    private(set) var plans: [TeamPlan] = []
    /// Each plan's price as the App Store shows it, by product ID; empty until all are known.
    private(set) var prices: [String: String] = [:]
    private var products: [String: Product] = [:]

    func loadPlans(from billing: URL, locale: Locale) async throws {
        struct Sold: Decodable { let plans: [TeamPlan] }
        let url = billing.appending(path: "plans").appending(queryItems: [URLQueryItem(name: "lang", value: locale.identifier(.bcp47))])
        plans = try await JSONDecoder().decode(Sold.self, from: URLSession.shared.data(from: url).0).plans
    }

    /// The prices of `plans`.
    func loadPrices() async throws {
        #if DEBUG
        if let preview = PreviewStore.current {
            if let prices = preview.prices { self.prices = prices } else { try await Task.sleep(for: .seconds(3600)) }
            return
        }
        #endif
        let found = try await Product.products(for: plans.map(\.id))
        guard !plans.isEmpty, found.count == plans.count else { throw StoreKitError.notAvailableInStorefront }
        products = Dictionary(uniqueKeysWithValues: found.map { ($0.id, $0) })
        prices = products.mapValues(\.displayPrice)
    }

    /// Buys plan `id` for the team, whose token Apple signs into the transaction so billing
    /// knows which team it is for; without one nothing is bought. The transaction is left for
    /// `deliver` to finish. All plans share one subscription group, so an Apple ID holds one
    /// plan: buying while it pays for another team's would move that plan here.
    func purchase(_ id: String, for teamId: String) async throws -> Outcome {
        #if DEBUG
        if let preview = PreviewStore.current {
            switch preview.purchase {
            case "waiting": try await Task.sleep(for: .seconds(3600)); return .pending
            case "pending": return .pending
            case "cancelled": return .cancelled
            case "failed": throw StoreKitError.networkError(URLError(.notConnectedToInternet))
            case "otherTeam": return .otherTeam
            default: return .purchased(1)
            }
        }
        #endif
        guard let product = products[id], let token = Self.token(teamId) else { throw StoreKitError.notAvailableInStorefront }
        for await case .verified(let owned) in StoreKit.Transaction.currentEntitlements
        where owned.appAccountToken != token {
            return .otherTeam
        }
        switch try await product.purchase(options: [.appAccountToken(token)]) {
        case .success(let result): return try .purchased(result.payloadValue.id)
        case .pending: return .pending
        case .userCancelled: return .cancelled
        @unknown default: return .cancelled
        }
    }

    /// The plan this Apple ID already pays for and its transaction ID, once the App Store is
    /// asked again; nil for none.
    func restore() async throws -> (plan: String, transaction: UInt64)? {
        #if DEBUG
        if let preview = PreviewStore.current { return preview.restore.map { ($0, 1) } }
        #endif
        try await AppStore.sync()
        for await case .verified(let transaction) in StoreKit.Transaction.currentEntitlements {
            return (transaction.productID, transaction.id)
        }
        return nil
    }

    /// Has billing apply transaction `id` to the team, and once it has answered for good,
    /// finishes the transaction with the App Store.
    static func deliver(_ id: UInt64, teamId: String, token: String) async -> Delivery {
        guard let usage: Usage = try? await WorkspaceAPI.request("teams/\(teamId)/computer-usage", token: token),
              let billing = usage.billingUrl.flatMap(URL.init(string:)) else { return .unconfirmed }
        var request = URLRequest(url: billing.appending(path: "teams/\(teamId)/apple/transactions"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(["transactionId": String(id)])
        let status = (try? await URLSession.shared.data(for: request)).flatMap { ($0.1 as? HTTPURLResponse)?.statusCode }
        let delivery: Delivery = switch status ?? 0 {
        case 200: .applied
        case 409: .otherTeam
        default: .unconfirmed
        }
        if delivery != .unconfirmed {
            for await case .verified(let transaction) in StoreKit.Transaction.unfinished where transaction.id == id {
                await transaction.finish()
            }
        }
        return delivery
    }

    /// Delivers what no paywall waited for: a purchase cut off before billing confirmed it, an
    /// approved Ask to Buy, a renewal. Runs while the app does.
    static func deliverUnfinished(token: String) async {
        for await case .verified(let transaction) in StoreKit.Transaction.unfinished { await deliver(transaction, token: token) }
        for await case .verified(let transaction) in StoreKit.Transaction.updates { await deliver(transaction, token: token) }
    }

    private static func deliver(_ transaction: StoreKit.Transaction, token: String) async {
        guard let teamId = transaction.appAccountToken.flatMap(Self.team) else { return }
        _ = await deliver(transaction.id, teamId: teamId, token: token)
    }

    /// The part of the team's `computer-usage` that says where billing is.
    private struct Usage: Decodable { let billingUrl: String? }

    /// The team's ID as a UUID: its 24 hex digits, then zeros.
    static func token(_ teamId: String) -> UUID? {
        guard teamId.count == 24 else { return nil }
        let hex = Array(teamId + "00000000")
        let groups = [0..<8, 8..<12, 12..<16, 16..<20, 20..<32].map { String(hex[$0]) }
        return UUID(uuidString: groups.joined(separator: "-"))
    }

    /// The team a token names, nil for a token `token` didn't make.
    static func team(_ token: UUID) -> String? {
        let hex = token.uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        return hex.hasSuffix("00000000") ? String(hex.prefix(24)) : nil
    }
}

#if DEBUG
/// UI tests stand in for the App Store with `NUPHOS_PREVIEW_STORE`, a JSON object: `prices` by
/// product ID (none keeps them loading), `purchase` as `waiting`, `pending`, `cancelled`,
/// `failed` or `otherTeam` (else bought), and `restore`, the product ID a restore finds.
private struct PreviewStore: Decodable {
    let prices: [String: String]?
    let purchase: String?
    let restore: String?

    static let current = ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_STORE"]
        .flatMap { try? JSONDecoder().decode(PreviewStore.self, from: Data($0.utf8)) }
}
#endif
