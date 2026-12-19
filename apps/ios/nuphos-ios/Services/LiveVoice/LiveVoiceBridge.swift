import Foundation

/// Minimal representation of an open Bot question bridged back to the voice model.
struct LiveVoiceOpenQuestion: Equatable, Sendable {
    let id: String
    let question: String
    let options: [String]?

    init(id: String, question: String, options: [String]? = nil) {
        self.id = id
        self.question = question
        self.options = options
    }

    init(_ botQuestion: BotQuestion) {
        self.id = botQuestion.request.id
        self.question = botQuestion.request.question
        self.options = botQuestion.request.options
    }
}

/// The 1:1 Bot chat that `ask_nuphos` posts to and reads replies from.
protocol LiveVoiceChannelLink: AnyObject {
    var botId: String { get }
    func postMessage(id: String, text: String) async throws
    func readPosts() async throws -> [ChannelPost]
    func readOpenQuestions() async throws -> [LiveVoiceOpenQuestion]
    func isBotWorking() async -> Bool
    func isBotOffline() async -> Bool
}

/// Bridges Gemini Live `ask_nuphos` tool calls to a 1:1 Bot chat (#7249, #7392):
/// posts the spoken request to the channel, reports newly opened Bot questions right away,
/// waits for the Bot's turn to finish, and returns a concise spoken summary while keeping
/// the full reply in chat.
final class ChannelAskNuphosBridge {
    static let inChatNote = "The full answer is in the chat."
    static let maxWaitSeconds: TimeInterval = 5 * 60
    static let tailLimit = 50

    private final class Run {
        let call: LiveVoiceFunctionCall
        let messageId: String
        let requestText: String
        var posted = false
        var postedAt: Date
        var seenPost = false
        var knownQuestions: Set<String> = []
        var toldQuestions: Set<String> = []

        init(call: LiveVoiceFunctionCall, messageId: String, requestText: String, now: Date) {
            self.call = call
            self.messageId = messageId
            self.requestText = requestText
            self.postedAt = now
        }
    }

    private let link: LiveVoiceChannelLink
    private let onRespond: (LiveVoiceFunctionResponse) -> Void
    private let onPendingChange: (Int, String?) -> Void
    private let newId: () -> String
    private let now: () -> Date
    private let pollInterval: Duration

    private var runs: [Run] = []
    private var cancelled: Set<String> = []
    private var consumedPosts: Set<String> = []
    private var closed = false
    private var checking = false
    private var recheck = false
    private var pollTask: Task<Void, Never>?

    init(
        link: LiveVoiceChannelLink,
        onRespond: @escaping (LiveVoiceFunctionResponse) -> Void,
        onPendingChange: @escaping (Int, String?) -> Void = { _, _ in },
        newId: @escaping () -> String = { UUID().uuidString.lowercased() },
        now: @escaping () -> Date = { .now },
        pollInterval: Duration = .seconds(4)
    ) {
        self.link = link
        self.onRespond = onRespond
        self.onPendingChange = onPendingChange
        self.newId = newId
        self.now = now
        self.pollInterval = pollInterval
    }

    func ask(_ calls: [LiveVoiceFunctionCall]) {
        guard !closed else { return }
        for call in calls {
            let request = call.args["request"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard call.name == "ask_nuphos", !request.isEmpty else {
                onRespond(LiveVoiceFunctionResponse(
                    id: call.id,
                    name: call.name,
                    response: ["error": .string("Unknown request.")]
                ))
                continue
            }
            let run = Run(call: call, messageId: newId(), requestText: request, now: now())
            runs.append(run)
            notifyPending()
            Task { [weak self] in
                await self?.send(run, request: request)
            }
        }
    }

    func cancel(_ ids: [String]) {
        let idSet = Set(ids)
        for id in idSet { cancelled.insert(id) }
        let before = runs.count
        runs.removeAll { idSet.contains($0.call.id) }
        if runs.isEmpty {
            pollTask?.cancel()
            pollTask = nil
        }
        if runs.count != before {
            notifyPending()
        }
    }

    func notifyChanged() {
        guard !closed, !runs.isEmpty else { return }
        Task { [weak self] in
            await self?.check()
        }
    }

    func close() {
        closed = true
        pollTask?.cancel()
        pollTask = nil
        runs.removeAll()
        notifyPending()
    }

    // MARK: - Internal flow

    private func send(_ run: Run, request: String) async {
        let existing = (try? await link.readOpenQuestions()) ?? []
        for q in existing { run.knownQuestions.insert(q.id) }
        guard !closed, runs.contains(where: { $0 === run }) else { return }

        do {
            try await link.postMessage(id: run.messageId, text: request)
        } catch {
            fail(run, error: error.localizedDescription)
            return
        }
        guard !closed, runs.contains(where: { $0 === run }) else { return }
        run.posted = true
        run.postedAt = now()
        ensurePolling()
        await check()
    }

    func check() async {
        guard !closed, !runs.isEmpty else { return }
        if checking {
            recheck = true
            return
        }
        checking = true
        defer {
            checking = false
            if recheck, !closed, !runs.isEmpty {
                recheck = false
                Task { [weak self] in await self?.check() }
            }
        }

        async let postsResult = try? link.readPosts()
        async let questionsResult = (try? link.readOpenQuestions()) ?? []
        async let workingResult = link.isBotWorking()

        let posts = await postsResult
        let questions = await questionsResult
        let working = await workingResult
        guard !closed else { return }

        announceQuestions(questions)
        if let posts {
            settleReplies(posts: posts, working: working)
        }
        settleTimeouts()

        if runs.contains(where: \.posted), await link.isBotOffline() {
            for run in runs where run.posted {
                fail(run, error: "The Bot is offline and could not reply.", details: Self.inChatNote)
            }
        }
    }

    private func announceQuestions(_ questions: [LiveVoiceOpenQuestion]) {
        let posted = runs.filter(\.posted)
        guard !posted.isEmpty else { return }
        for asked in questions {
            guard let target = posted.first(where: {
                !$0.knownQuestions.contains(asked.id) && !$0.toldQuestions.contains(asked.id)
            }) else { continue }

            for run in runs { run.toldQuestions.insert(asked.id) }
            var payload: [String: JSONValue] = [
                "needs_input": .string(asked.question),
                "details": .string("The question is waiting in the chat."),
            ]
            if let options = asked.options, !options.isEmpty {
                payload["options"] = .array(options.map { .string($0) })
            }
            reply(target, response: payload, willContinue: true)
        }
    }

    private func settleReplies(posts: [ChannelPost], working: Bool) {
        var indexById: [String: Int] = [:]
        indexById.reserveCapacity(posts.count)
        for (idx, post) in posts.enumerated() { indexById[post.id] = idx }
        let oldestDate = posts.first?.sentAt

        let botPosts: [(index: Int, post: ChannelPost)] = posts.enumerated().compactMap { idx, post in
            guard !consumedPosts.contains(post.id),
                  post.isAgent,
                  post.senderId == link.botId,
                  !post.isRecord,
                  !post.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return (idx, post)
        }

        for run in Array(runs) {
            guard run.posted, runs.contains(where: { $0 === run }) else { continue }
            guard let postIndex = indexById[run.messageId] else {
                let scrolledPast = run.seenPost || (posts.count >= Self.tailLimit && (oldestDate.map { $0 > run.postedAt } ?? false))
                if scrolledPast {
                    fail(run, error: "The reply scrolled past recent messages. Check the chat.", details: Self.inChatNote)
                }
                continue
            }
            run.seenPost = true
            // Wait for the Bot's turn to end so interim progress posts are not spoken as the answer.
            if working { continue }

            let after = botPosts.filter { entry in
                entry.index > postIndex
                    && !consumedPosts.contains(entry.post.id)
                    && (entry.post.replyTo?.id == nil || entry.post.replyTo?.id == run.messageId)
            }
            guard !after.isEmpty else { continue }

            let quoted = after.filter { $0.post.replyTo?.id == run.messageId }
            let matched = quoted.isEmpty ? after : quoted
            for entry in matched { consumedPosts.insert(entry.post.id) }

            drop(run)
            let finalText = LiveVoiceProtocol.spokenText(from: matched.last!.post.text)
            reply(run, response: [
                "result": .string(finalText),
                "details": .string(Self.inChatNote),
            ])

            // Back-to-back requests posted before the Bot replied were handled together in one turn.
            if quoted.isEmpty, let lastIndex = matched.last?.index {
                for other in Array(runs) {
                    guard other.posted,
                          let otherIndex = indexById[other.messageId],
                          otherIndex < lastIndex else { continue }
                    drop(other)
                    reply(other, response: [
                        "result": .string("Covered in the reply just posted."),
                        "details": .string(Self.inChatNote),
                    ])
                }
            }
        }
    }

    private func settleTimeouts() {
        let current = now()
        for run in Array(runs) where run.posted {
            if current.timeIntervalSince(run.postedAt) >= Self.maxWaitSeconds {
                fail(run, error: "The Bot did not reply in time. Check the chat for updates.", details: Self.inChatNote)
            }
        }
    }

    private func reply(_ run: Run, response: [String: JSONValue], willContinue: Bool = false) {
        guard !cancelled.contains(run.call.id) else { return }
        onRespond(LiveVoiceFunctionResponse(
            id: run.call.id,
            name: run.call.name,
            response: response,
            scheduling: "WHEN_IDLE",
            willContinue: willContinue ? true : nil
        ))
    }

    private func fail(_ run: Run, error: String, details: String? = nil) {
        drop(run)
        var payload: [String: JSONValue] = ["error": .string(error)]
        if let details { payload["details"] = .string(details) }
        reply(run, response: payload)
    }

    private func drop(_ run: Run) {
        runs.removeAll { $0 === run }
        if runs.isEmpty {
            pollTask?.cancel()
            pollTask = nil
        }
        notifyPending()
    }

    private func ensurePolling() {
        guard pollTask == nil, !closed, !runs.isEmpty else { return }
        let interval = pollInterval
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                guard let self, !Task.isCancelled, !self.closed, !self.runs.isEmpty else { break }
                await self.check()
            }
        }
    }

    private func notifyPending() {
        onPendingChange(runs.count, runs.last?.requestText)
    }
}
