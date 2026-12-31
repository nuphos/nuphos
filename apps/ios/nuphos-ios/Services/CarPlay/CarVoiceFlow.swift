import Foundation

/// The identity of a tap includes the workspace generation. An async result
/// from an earlier login, connectivity session or attempt is never reusable.
struct CarVoiceFlow {
    struct Scope: Equatable {
        let user: String
        let team: String
        let generation: Int
        let connection: UUID
    }

    struct Target: Equatable {
        let bot: String
        let name: String
        let avatar: String?
        let background: String?
        let pinned: Bool
    }

    struct Attempt: Equatable {
        let id = UUID()
        let scope: Scope
        let target: Target
    }

    enum Event {
        case phoneBackground, carBackground, disconnect, hangUp, accountChanged
    }

    private(set) var current: Attempt?

    mutating func begin(scope: Scope, target: Target, choices: [Target]) -> Attempt? {
        guard current == nil, !target.bot.isEmpty, choices.contains(target) else { return nil }
        let attempt = Attempt(scope: scope, target: target)
        current = attempt
        return attempt
    }

    func accepts(_ attempt: Attempt, in scope: Scope?) -> Bool {
        guard let scope, let current else { return false }
        return current.id == attempt.id && scope == current.scope && current == attempt
    }

    mutating func handle(_ event: Event, connected: Bool) -> Bool {
        guard current != nil else { return false }
        switch event {
        case .phoneBackground:
            return false
        case .carBackground where connected:
            // Changing the visible app doesn't end a connected audio session.
            return false
        case .carBackground, .hangUp, .disconnect, .accountChanged:
            current = nil
            return true
        }
    }

    static func ordered(_ targets: [Target]) -> [Target] {
        var seen = Set<String>()
        return (targets.filter(\.pinned) + targets.filter { !$0.pinned })
            .filter { !$0.bot.isEmpty && seen.insert($0.bot).inserted }
    }

    static func callable(attempt: Attempt, team: String, bot: String?, refreshed: Bool,
                         readOnly: Bool, offline: Bool) -> Bool {
        refreshed && team == attempt.scope.team && bot == attempt.target.bot && !readOnly && !offline
    }
}
