import Foundation

/// Handles are random and scoped to a single phone connection. The watch
/// cannot address a channel by ID or use a menu handle as a write handle.
@MainActor
final class CompanionMenu {
    let revision = UUID()
    private var offered: [UUID: DirectSelection] = [:]
    private var cursor: String?
    private var section: PickerSection = .bots
    private var continuation: UUID?
    private var seen = Set<String>()
    private var operation = UUID()
    private(set) var router: CompanionRouter?

    func page(_ next: UUID?, section requested: PickerSection = .bots, fetch: (String?) async throws -> ([DirectSelection], String?),
              valid: () -> Bool) async throws -> LiveReply.Value {
        guard valid(), next == nil || (next == continuation && section == requested) else { throw LiveProblem.changed }
        let action = UUID()
        operation = action
        router = nil
        if next == nil {
            section = requested
            offered = [:]
            seen = []
            cursor = nil
            continuation = nil
        }
        let (rows, after) = try await fetch(cursor)
        guard valid(), operation == action else { throw LiveProblem.changed }
        var targets: [LiveTarget] = []
        for row in rows where row.isGroup == (section == .groups) && !seen.contains(row.channel) {
            guard row.isGroup || row.access == .send else { continue }
            guard row.name.utf8.count <= 512 else { continue }
            seen.insert(row.channel)
            offered[row.selection] = row
            targets.append(row.target)
        }
        cursor = after
        continuation = after == nil ? nil : UUID()
        return .menu(targets, more: continuation)
    }

    /// Prototype: the group thumbnail for a handle this menu offered.
    func photo(_ handle: UUID) -> Data? { offered[handle]?.thumb }

    /// Prototype: a member's uploaded picture, fetched and shrunk on request. Only
    /// the https address the phone itself read from the group is ever fetched.
    func facePhoto(_ handle: UUID, face: Int) async -> Data? {
        guard let urls = offered[handle]?.memberURLs, urls.indices.contains(face),
              let url = URL(string: urls[face]), url.scheme == "https" else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.httpShouldHandleCookies = false
        guard let (raw, _) = try? await URLSession.shared.data(for: request), raw.count <= 2_000_000 else { return nil }
        return GroupThumbnail.face(from: raw)
    }

    func open(_ handle: UUID, api: DirectAPI, valid: () -> Bool) async throws -> LiveTarget {
        guard valid(), let option = offered[handle] else { throw LiveProblem.changed }
        let action = UUID()
        operation = action
        router = nil
        let row = try await api.detail(option.channel, tail: 0)
        guard valid(), operation == action else { throw LiveProblem.changed }
        let next = option.isGroup
            ? DirectSelection(group: row, team: option.team, account: option.account,
                              policy: option.access == .send ? .send : .read)
            : DirectSelection(row: row, team: option.team, account: option.account, access: option.access)
        guard let chosen = next, chosen.isGroup || chosen.access == .send else { throw LiveProblem.changed }
        try option.check(row, binding: handle)
        guard chosen.avatar == option.avatar else { throw LiveProblem.changed }
        router = CompanionRouter(api: api, destination: chosen)
        return chosen.target
    }
}
