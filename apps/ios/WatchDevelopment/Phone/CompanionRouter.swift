import CryptoKit
import Foundation

/// Write identifiers are local to one selection. Keep a keyed fingerprint
/// instead of the draft or answers, so a receipt cannot confirm different input.
@MainActor
final class CompanionRouter {
    private enum Write: Hashable {
        case message(UUID)
        case answer(String)
    }
    private var pending: Set<Write> = []
    private let key = SymmetricKey(size: .bits256)
    private var receipts: [Write: (tag: HMAC<SHA256>.MAC, confirmed: Bool)] = [:]
    private let api: DirectAPI
    let destination: DirectSelection

    init(api: DirectAPI, destination: DirectSelection) {
        self.api = api
        self.destination = destination
    }

    func route(_ query: LiveQuery, current: () -> DirectSelection?) async -> LiveReply.Value {
        guard current() == destination else { return .failure(.changed) }
        let write: Write?
        let payload: Data
        switch query.live {
        case .directory, .groups, .choose, .inbox, .inboxAct, .photo: return .failure(.changed)
        case .status:
            return .target(destination.target)
        case .read, .questions:
            write = nil
            payload = Data()
        case let .answer(selection, card, indices, confirmed):
            guard selection == destination.selection, confirmed, card.utf8.count == 64,
                  !indices.isEmpty, indices.count <= 10 else { return .failure(.outdated) }
            write = .answer(card)
            payload = Data(indices.map(String.init).joined(separator: ",").utf8)
        case let .send(selection, draft, text, confirmed, group):
            guard selection == destination.selection, (group == true) == destination.isGroup, confirmed else { return .failure(.changed) }
            write = .message(draft)
            payload = Data(text.utf8)
        }
        let tag = write.map { _ in HMAC<SHA256>.authenticationCode(for: payload, using: key) }
        if let write, let tag {
            if let prior = receipts[write] {
                switch write {
                case .message(let id):
                    guard prior.tag == tag else { return .failure(.delivery) }
                    if prior.confirmed { return .accepted(id) }
                case .answer(let card):
                    guard prior.tag == tag else { return .failure(.outdated) }
                    if prior.confirmed { return .answered(card) }
                }
            }
            guard pending.insert(write).inserted else {
                switch write {
                case .answer: return .failure(.uncertain)
                case .message: return .failure(.delivery)
                }
            }
        }
        defer { if let write { pending.remove(write) } }
        do {
            let result = try await DirectService.handle(query, api: api, current: current)
            guard current() == destination else { return .failure(.changed) }
            if let write, let tag { receipts[write] = (tag, true) }
            return result
        } catch {
            guard current() == destination else { return .failure(.changed) }
            let reason: LiveProblem
            switch error {
            case DirectSelection.Denied.changed: reason = .changed
            case DirectSelection.Denied.cannotPost: reason = .readOnly
            case is WristInputError: reason = .large
            case let problem as LiveProblem: reason = problem
            default:
                switch query.live {
                case .send: reason = .delivery
                case .answer: reason = .uncertain
                default: reason = .offline
                }
            }
            // An ambiguous write binds the ID to this content, never to an
            // error. A matching explicit retry goes through all checks again.
            if let write, let tag, reason == .uncertain || reason == .delivery {
                receipts[write] = (tag, false)
            }
            return .failure(reason)
        }
    }
}
