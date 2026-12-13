import Foundation

/// Every new selection has its own short-lived handles. Retain only the
/// outcome of a write, never draft text or selected answers.
@MainActor
final class CompanionRouter {
    private enum Write: Hashable {
        case message(UUID)
        case answer(String)
    }
    private var pending: Set<Write> = []
    private var finished: [Write: LiveReply.Value] = [:]
    private let api: DirectAPI
    let destination: DirectSelection

    init(api: DirectAPI, destination: DirectSelection) {
        self.api = api
        self.destination = destination
    }

    func route(_ query: LiveQuery, current: () -> DirectSelection?) async -> LiveReply.Value {
        guard current() == destination else { return .failure(.changed) }
        let write: Write?
        switch query.live {
        case .directory, .groups, .choose: return .failure(.changed)
        case .status:
            return .target(destination.target)
        case .read, .questions:
            write = nil
        case let .answer(selection, card, indices, confirmed):
            guard selection == destination.selection, confirmed, card.utf8.count == 64,
                  !indices.isEmpty, indices.count <= 10 else { return .failure(.outdated) }
            write = .answer(card)
        case let .send(selection, draft, _, confirmed, group):
            guard selection == destination.selection, (group == true) == destination.isGroup, confirmed else { return .failure(.changed) }
            write = .message(draft)
        }
        if let write {
            if let prior = finished[write] {
                if case .failure = prior { return prior }
                // A reused ID with a different payload must not look successful.
                switch write {
                case .answer: return .failure(.outdated)
                case .message: return .failure(.delivery)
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
            if let write { finished[write] = result }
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
            if let write, reason == .uncertain || reason == .delivery {
                finished[write] = .failure(reason)
            }
            return .failure(reason)
        }
    }
}
