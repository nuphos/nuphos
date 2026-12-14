import Foundation

extension DirectSelection {
    var target: LiveTarget {
        let asset = avatar.flatMap { LiveTarget.bundled.contains($0) ? $0 : nil }
        return LiveTarget(id: selection, name: name, avatar: asset, writable: access == .send, group: isGroup ? true : nil,
                          photoTag: thumb.map(GroupThumbnail.tag), members: members)
    }
}

@MainActor
protocol DirectAPI: AnyObject {
    func detail(_ channel: String, tail: Int?) async throws -> DirectChat
    func pending(for selection: DirectSelection, valid: () -> Bool) async throws -> PhoneQuestions
    func respond(to entry: PhoneQuestions.Entry, selection: DirectSelection, indices: [Int]) async throws
    func checkConsent() async throws
    func deliver(_ body: DirectSelection.Body, channel: String) async throws -> String
}

@MainActor
enum DirectService {
    // Every await is a point at which the wearer might have changed the
    // selection or signed out. Never re-target an in-flight request.
    static func handle(_ request: LiveQuery, api: DirectAPI,
                       current: () -> DirectSelection?) async throws -> LiveReply.Value {
        func selected(_ id: UUID) throws -> DirectSelection {
            guard let s = current(), s.selection == id else { throw LiveProblem.changed }
            return s
        }
        func currentQuestions(_ s: DirectSelection) async throws -> PhoneQuestions {
            guard !s.isGroup, s.access == .send else { throw LiveProblem.readOnly }
            let detail = try await api.detail(s.channel, tail: 0)
            guard current() == s else { throw LiveProblem.changed }
            try s.check(detail, binding: s.selection)
            guard detail.readOnly == false else { throw LiveProblem.readOnly }
            let questions = try await api.pending(for: s) { current() == s }
            guard current() == s else { throw LiveProblem.changed }
            return questions
        }
        switch request.live {
        case .questions(let key):
            let s = try selected(key)
            return .questions(try await currentQuestions(s).batch)
        case .answer(let key, let card, let indices, let confirmed):
            let s = try selected(key)
            guard !s.isGroup, s.access == .send, confirmed, card.utf8.count == 64, !indices.isEmpty, indices.count <= 10
            else { throw LiveProblem.outdated }
            try await api.checkConsent()
            guard current() == s else { throw LiveProblem.changed }
            let fresh = try await currentQuestions(s)
            guard current() == s, let entry = fresh.entries.first(where: { $0.card.id == card }),
                  entry.card.picks(indices) != nil else { throw LiveProblem.outdated }
            try Task.checkCancellation()
            try await api.respond(to: entry, selection: s, indices: indices)
            guard current() == s else { throw LiveProblem.changed }
            return .answered(card)
        // The bridge answers these before the router sees them.
        case .directory, .groups, .choose, .inbox, .inboxAct, .photo: throw LiveProblem.changed
        case .status:
            return .target(current()?.target)
        case .read(let key, let before, let known):
            let s = try selected(key)
            func fetch(_ tail: Int?) async throws -> (DirectChat, [WristPost]) {
                let result = try await api.detail(s.channel, tail: tail)
                guard try selected(key) == s else { throw LiveProblem.changed }
                let rows = try s.transcript(result, binding: key)
                return (result, rows)
            }
            if let known, before == nil {
                let (probe, posts) = try await fetch(1)
                if posts.last?.fragments().last?.id == known {
                    return .unchanged(writable: s.access == .send && probe.readOnly == false)
                }
            }
            // A short tail for normal use. Only ask for the full history on a
            // backwards scroll or if the entire tail consists of system events.
            var (detail, posts) = try await fetch(before == nil ? 48 : nil)
            if before == nil && posts.isEmpty && (detail.messagesFirstIndex ?? 0) > 0 {
                (detail, posts) = try await fetch(nil)
            }
            let page = try LivePage.pack(posts.flatMap { $0.fragments() }, before: before,
                                         truncated: (detail.messagesFirstIndex ?? 0) > 0)
            return .history(page, writable: s.access == .send && detail.readOnly == false)
        case .send(let key, let draft, let text, let confirmed, let group):
            let s = try selected(key)
            guard (group == true) == s.isGroup else { throw LiveProblem.changed }
            guard confirmed, s.access == .send else { throw LiveProblem.readOnly }
            guard try clean(text) == text else { throw LiveProblem.large }
            try await api.checkConsent()
            guard try selected(key) == s else { throw LiveProblem.changed }
            let detail = try await api.detail(s.channel, tail: 0)
            guard try selected(key) == s else { throw LiveProblem.changed }
            let payload = try s.post(detail, binding: key, draft: draft, confirmed: confirmed, text: text)
            try Task.checkCancellation()
            let receipt = try await api.deliver(payload, channel: s.channel)
            guard try selected(key) == s else { throw LiveProblem.changed }
            guard receipt == payload.id else { throw LiveProblem.delivery }
            return .accepted(draft)
        }
    }
}
