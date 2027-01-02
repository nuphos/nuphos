import Foundation
import Observation

/// A chat: people and agents talking. It runs no agent of its own; each agent
/// here answers from its own session. Polled while it is the open chat, as the
/// desktop's `useChannel` is: a cheap probe, and the full read only when it changed.
@Observable
final class ChannelSession {
    static let pollInterval: Duration = .seconds(4)
    private static let usualTail = 200
    /// The most messages the server gives in one read.
    private static let longestTail = 1_000

    let channelId: String
    let teamId: String
    private(set) var title: String
    /// The chat's icon: the members other than the viewer that it shows.
    var faces: [ChatFace] = []
    /// The group's own photo, which its icon shows in place of the faces.
    var groupPhoto: String?
    /// The Bot this is the 1:1 chat of; nil in a group chat, even one with only a Bot in it.
    var botId: String?
    /// The Bot whose questions this chat shows: the backend's choice, named chat or not.
    private(set) var questionsBotId: String?
    private(set) var stored: [ChannelPost] = []
    private(set) var events: [AgentConversationDetail.TimelineEvent] = []
    private(set) var agents: [ChannelAgent] = []
    private(set) var loaded = false
    /// Reads since the chat was opened, or the app came back to it.
    private var reads = 0
    /// Whether new posts arrive on screen: not those the first read finds, which were
    /// posted while the chat was closed and show as if they had been there all along.
    var animatesArrivals: Bool { reads > 1 }
    private(set) var loadError: String?
    private(set) var readOnly = false
    /// Posts shown at once, until the chat returns them under the same id.
    private(set) var sending: [ChannelPost] = []
    /// What a sending post attached, drawn from the device until it is posted,
    /// and how far it has uploaded.
    private(set) var sendingUploads: [String: SendingUpload] = [:]
    struct SendingUpload {
        let attachments: [ComposerAttachment]
        let progress = Progress()
        let clears = TransferFiles.clears
    }
    /// Each posted file group's files, read once its post shows, so the chat
    /// shows without waiting on them; a card drawn before then reads its own (#3525).
    private(set) var files: [String: [TransferDownloadGroup.File]] = [:]
    /// What each Nuphos object the posts name is now, for this viewer (#6602).
    private(set) var entities: [EntityRef: ResolvedEntity] = [:]
    /// The latest send, so the transcript returns to the end for it.
    private(set) var lastSubmittedRowID: String?
    /// A post that could not be sent goes back into the composer.
    var unsent: ComposerSubmission?
    /// The post the next one answers, quoted above the composer.
    var replying: ChannelReply?
    var sendError: String?
    /// A passing word over the chat, as Desktop's toast: who could not be added to a new group chat.
    var notice: String?
    /// In a Bot's chat: the open questions of the Bot and of every agent under it.
    let questions: OpenQuestions
    /// The conversation record owner (`detail.owner.id`, or `viewerId` when `isOwner`).
    private var recordOwnerId: String?
    private var ownsRecord = false
    var ownerId: String? { recordOwnerId ?? (ownsRecord ? viewerId : nil) }
    /// The signed-in person: whose posts sit on the right.
    var viewerId: String? { didSet { updateReactionViewer() } }
    var me: ChatMessage.Sender? { didSet { updateReactionViewer() } }
    /// The posts' reactions as shown, with the viewer's own changes while they save.
    let reactions: MessageReactions

    private let token: String
    private(set) var revision: AgentConversationDetail.ChannelRevision?
    /// A resend of the same post reuses its id, so a post that did land is not doubled.
    private var retry: (key: String, id: String)?

    init(token: String, teamId: String, channelId: String, title: String) {
        self.token = token
        self.teamId = teamId
        self.channelId = channelId
        self.title = title
        questions = OpenQuestions(token: token, teamId: teamId)
        reactions = MessageReactions(token: token, teamId: teamId, sessionId: channelId)
        // The chat opens on its last read, as a messaging app does; `refresh` reads it again.
        if let detail = NuphosAPI.cachedConversationDetail(token: token, sessionId: channelId) {
            var agents = LaunchCache.chat(Self.agentsName(channelId), token: token)
                .flatMap { try? JSONDecoder().decode(AgentsEnvelope.self, from: $0).agents } ?? []
            // A turn running at the last read may be long over: only a new read says who is at work.
            for i in agents.indices { agents[i].runtimeState = nil }
            apply(detail, agents: agents)
        }
    }

    var posts: [ChannelPost] { stored + ChannelPost.stillSending(stored: stored, sending: sending) }

    // MARK: - Reading

    /// Why the open chat is read again: the poll's tick, a change the server pushed, or its
    /// change stream coming up (it may have missed some while down) or going down.
    private enum Wake { case tick, changed, up, down }

    /// Reads the chat until cancelled. `AgentStore.poll` runs it while this is the open chat.
    /// The server pushes which conversations changed (#3906), so the chat is read the moment it
    /// does and polls only while that stream is down. Its questions are polled either way.
    func poll() async {
        reads = 0
        let (wakes, wake) = AsyncStream.makeStream(of: Wake.self)
        let ticker = Task {
            while !Task.isCancelled {
                wake.yield(.tick)
                try? await Task.sleep(for: Self.pollInterval)
            }
        }
        let changes = Task { await followChanges(wake) }
        defer {
            ticker.cancel()
            changes.cancel()
        }
        var pushed = false
        // One read at a time, so an older read never lands over a newer one.
        for await reason in wakes {
            switch reason {
            case .up:
                pushed = true
                await refresh(force: true)
            case .down: pushed = false
            case .changed:
                changePending = false
                await refresh(force: true)
            case .tick:
                // A pushed chat's posts are read only when it changes; who is here, and its links, still are.
                await refresh(probe: !pushed)
                await refreshQuestions()
            }
        }
    }

    /// A pushed change waits to be read: more changes before that read need no read of their own.
    private var changePending = false

    /// Follows the team's changes, waking the chat for its own, and reconnects with backoff.
    private func followChanges(_ wake: AsyncStream<Wake>.Continuation) async {
        // Without the stream, the chat keeps polling.
        await TeamChanges.follow(token: token, teamId: teamId, opened: { wake.yield(.up) }, dropped: { wake.yield(.down) }) { event in
            guard !changePending, JSONValue.parse(event.data)?["sessionId"]?.stringValue == channelId else { return }
            changePending = true
            wake.yield(.changed)
        }
    }

    /// How many of the newest messages a read asks for: more once a jump went further back.
    private var tail = ChannelSession.usualTail
    /// The server holds messages older than the ones read.
    private var hasEarlier = false

    /// Reads the chat again for a post not among the ones read, then further back. One that is gone
    /// or cannot be read leaves the chat as it was.
    func loadBack(to postId: String) async {
        func found() -> Bool { stored.contains { $0.id == postId } }
        if !found() { await refresh(force: true) }
        guard !found(), hasEarlier else { return }
        tail = Self.longestTail
        await refresh(force: true)
        if !found() { tail = Self.usualTail }
    }

    /// Posts a search found before the ones read stay above them, until a read no longer reaches them.
    private var showsOlder = false

    /// Puts `older`, posts up to or into the ones read, above them, so the chat can go to one.
    func showOlder(_ older: [ChannelPost]) {
        let read = Set(stored.map(\.id))
        let missing = older.prefix { !read.contains($0.id) }
        guard !missing.isEmpty else { return }
        stored = missing + stored
        showsOlder = true
    }

    private var readsStarted = 0
    private var lastApplied = 0

    /// Who is here, then the probe and the full read when the chat changed; `force` reads
    /// it without the probe, and no `probe` skips both. Files whose links ran out are read again.
    /// `applied` runs as soon as a full read is on the chat, before its files and links are read.
    func refresh(force: Bool = false, probe: Bool = true, applied: () -> Void = {}) async {
        readsStarted += 1
        let ticket = readsStarted
        do {
            // Who is here is read every time: a computer coming back changes their
            // presence but not the chat, so the probe would never see it.
            async let listed = Self.listAgents(token: token, teamId: teamId, channelId: channelId)
            // The probe reads the newest post, so an open chat is read up to it: a
            // post's activity can land after the transcript change the probe compares.
            var changed = force || !loaded
            if !changed, probe {
                changed = try await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: channelId, tail: 1).channelRevision != revision
            }
            if changed {
                let read = try await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: channelId, tail: tail)
                // A post this device sent replaces its sending row with its files read, so they
                // never drop out and come back; the rest show first and read theirs after.
                await resolveFiles(of: read.messages.compactMap(ChannelPost.init).filter { sendingUploads[$0.id] != nil })
                let people = try await listed
                // A read that started before the one on screen is older, however late it lands.
                guard ticket > lastApplied else { return }
                lastApplied = ticket
                apply(read, agents: people)
                reads += 1
                applied()
            } else {
                let people = try await listed
                if people != agents { agents = people }
            }
            await resolveFiles(of: stored)
            await resolveEntities()
        } catch {
            // Cancelled (the chat closed, the app left the foreground): not a
            // failure, and not loaded, so the next poll reads it (#3620).
            if !loaded, !Task.isCancelled { loadError = error.localizedDescription; loaded = true }
        }
    }

    private func apply(_ detail: AgentConversationDetail, agents listed: [ChannelAgent]) {
        let read = detail.messages.compactMap(ChannelPost.init)
        let older = showsOlder ? stored.firstIndex { $0.id == read.first?.id } ?? 0 : 0
        showsOlder = older > 0
        stored = stored[..<older] + read
        sending = ChannelPost.stillSending(stored: stored, sending: sending)
        sendingUploads = sendingUploads.filter { id, _ in sending.contains { $0.id == id } }
        hasEarlier = (detail.messagesFirstIndex ?? 0) > 0
        events = detail.timelineEvents
        agents = listed
        // A teammate's Bot is in none of this viewer's lists: its face comes from the chat.
        for agent in listed { BotFaces.shared.learn(agent.sessionId, avatar: agent.avatar, background: agent.avatarBackground) }
        recordOwnerId = detail.owner?.id
        ownsRecord = detail.isOwner == true
        readOnly = detail.readOnly ?? false
        updateReactionViewer()
        if let title = detail.title, !title.isEmpty { self.title = title }
        faces = detail.faces
        groupPhoto = detail.groupPhoto
        botId = detail.botId
        questionsBotId = detail.questionsBotId ?? detail.botId
        revision = detail.channelRevision
        loadError = nil
        loaded = true
    }

    /// Anyone who may post here may react; a read-only viewer only sees the reactions.
    private func updateReactionViewer() {
        reactions.viewer = readOnly ? nil : viewerId.map { MessageReaction.Reactor(type: "user", id: $0, name: me?.name ?? "") }
    }

    /// File groups the chat answered "not found" for.
    @ObservationIgnored private var unfound: Set<String> = []

    private func resolveFiles(of posts: [ChannelPost]) async {
        // Unread, or read with links that no longer load.
        let missing = Set(posts.flatMap { $0.uploads.map(\.groupId) + $0.downloads })
            .filter { !unfound.contains($0) && files[$0]?.contains(where: \.linkExpired) ?? true }
        await withTaskGroup(of: (String, Result<[TransferDownloadGroup.File], Error>).self) { group in
            for id in missing {
                group.addTask { [self] in
                    do { return (id, .success(try await transferGroup(id).readyFiles)) }
                    catch { return (id, .failure(error)) }
                }
            }
            for await (id, read) in group {
                switch read {
                case .success(let ready): files[id] = ready
                // Gone for good: no files, so the card shows it expired.
                case .failure(let error) where TransferDownloadGroup.isGone(error): files[id] = []
                // Not found won't change by the next refresh: only the card reads it from here.
                case .failure(AgentChatAPI.Conflict.other("not_found", _, _)): unfound.insert(id)
                // Any other failed read stays out, so the next refresh, or the card itself, tries again.
                case .failure: break
                }
            }
        }
        // The files this device just sent stay on it as their copies, so their cards draw
        // from the device rather than waiting on a link. A group keeps the order they went up in.
        // Copies dropped since the send stay dropped: those cards download theirs.
        for post in posts {
            guard let upload = sendingUploads[post.id], upload.clears == TransferFiles.clears else { continue }
            let sent = post.uploads.flatMap { files[$0.groupId] ?? [] }
            for (attachment, file) in zip(upload.attachments, sent) where attachment.uploadName == file.fileName {
                let local = TransferFiles.path(file)
                guard !FileManager.default.fileExists(atPath: local.path) else { continue }
                try? FileManager.default.createDirectory(at: local.deletingLastPathComponent(), withIntermediateDirectories: true)
                switch attachment.kind {
                case .image(let data): try? data.write(to: local)
                // A link, not a copy: a long video costs nothing before the post shows.
                case .file(let url): try? FileManager.default.linkItem(at: url, to: local)
                }
            }
        }
    }

    var entitiesRead = ContinuousClock.now

    /// Reads the objects the posts name, as cards or as links in their text: new ones at once,
    /// all of them again every 30 s, as the desktop does, so a to-do done elsewhere shows done.
    private func resolveEntities() async {
        let refs = Array(Set(stored.flatMap { $0.refs + EntityRef.linked(in: $0.text) }))
        let stale = ContinuousClock.now - entitiesRead > .seconds(30)
        guard !refs.isEmpty, stale || refs.contains(where: { entities[$0] == nil }) else { return }
        entitiesRead = .now
        for start in stride(from: 0, to: refs.count, by: 50) {
            let batch = Array(refs[start..<min(start + 50, refs.count)])
            guard let read = await questions.resolve(batch) else {
                // A failed read keeps what was read before; one never read shows as unavailable, as on the
                // desktop, until the read 30 s on.
                if !Task.isCancelled { for ref in batch where entities[ref] == nil { entities[ref] = .unavailable(ref) } }
                continue
            }
            entities.merge(read) { $1 }
        }
    }

    /// A file posted here, with fresh links, for anyone who can read the chat.
    func transferGroup(_ groupId: String) async throws -> TransferDownloadGroup {
        try await WorkspaceAPI.request("agent/conversations/\(channelId)/attachments/\(groupId)",
                                       query: [URLQueryItem(name: "teamId", value: teamId)], token: token)
    }

    private struct AgentsEnvelope: Decodable { let agents: [ChannelAgent] }
    private static func agentsName(_ channelId: String) -> String { "\(channelId).agents" }

    private static func listAgents(token: String, teamId: String, channelId: String) async throws -> [ChannelAgent] {
        let data = try await AgentChatAPI.send(
            "GET", "agent/conversations/\(channelId)/agents", query: [URLQueryItem(name: "teamId", value: teamId)], token: token,
            body: JSONValue?.none, timeout: 60)
        let agents = try JSONDecoder().decode(AgentsEnvelope.self, from: data).agents
        LaunchCache.storeChat(data, as: agentsName(channelId), team: teamId, token: token)
        return agents
    }

    // MARK: - Questions

    /// The chat the backend asks a Bot's questions in reads the pending listing, as the desktop's does;
    /// any other chat has none.
    func refreshQuestions() async {
        guard let bot = questionsBotId else { return }
        await questions.refresh { BotQuestions.under(bot: bot, rows: $0) }
    }

    // MARK: - Posting

    /// Shown at once; files upload first, then the post goes out with their group.
    struct BoxWake {
        let runtimeId: String
    }

    /// How often, and how many times, a waking computer is asked whether it is up: about 90 s.
    /// Variables only so `tests/ChannelWakeTests.swift` can shorten them.
    static var wakeCheckInterval: Duration = .seconds(2)
    static var wakeChecks = 45

    private(set) var wakingPostId: String?
    private(set) var wakeFailed = false
    private var waitingPost: (id: String, text: String, reply: ChannelReply?, mentions: [ComposerMention], box: BoxWake)?

    func send(_ submission: ComposerSubmission, waking box: BoxWake? = nil) {
        guard waitingPost == nil else { return }
        let text = submission.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !submission.attachments.isEmpty else { return }
        let reply = replying
        replying = nil
        let id = postID(text: text, reply: reply, attachments: submission.attachments)
        sending.append(ChannelPost(
            id: id, senderId: viewerId ?? "", isAgent: false, name: me?.name ?? "You", avatar: me?.avatar,
            text: text, sentAt: .now, replyTo: reply, sending: true))
        let upload = submission.attachments.isEmpty ? nil : SendingUpload(attachments: submission.attachments)
        sendingUploads[id] = upload
        lastSubmittedRowID = "post.\(id)"
        if let box {
            waitingPost = (id, text, reply, submission.mentions, box)
            retryBoxWake()
        } else {
            submit(id: id, text: text, reply: reply, mentions: submission.mentions, submission: submission)
        }
    }

    func retryBoxWake() {
        guard wakingPostId == nil, let post = waitingPost else { return }
        wakingPostId = post.id
        wakeFailed = false
        Task {
            defer { wakingPostId = nil }
            do {
                struct Status: Decodable { let online: Bool }
                let path = "teams/\(teamId)/agent-runtimes/\(post.box.runtimeId)/status"
                do {
                    let status: Status = try await WorkspaceAPI.request(
                        path, query: [URLQueryItem(name: "wake", value: "1")], token: token)
                    if status.online {
                        waitingPost = nil
                        submit(id: post.id, text: post.text, reply: post.reply, mentions: post.mentions, submission: nil)
                        return
                    }
                } catch AgentChatAPI.Conflict.runtimeOffline {
                    // A waking computer can still report offline until its runtime reconnects.
                }
                for _ in 0..<Self.wakeChecks {
                    try await Task.sleep(for: Self.wakeCheckInterval)
                    let current: Status? = try? await WorkspaceAPI.request(path, token: token)
                    if current?.online == true {
                        waitingPost = nil
                        submit(id: post.id, text: post.text, reply: post.reply, mentions: post.mentions, submission: nil)
                        return
                    }
                }
                wakeFailed = true
            } catch {
                wakeFailed = true
            }
        }
    }

    /// Posts a caller-supplied message id for a live voice `ask_nuphos` request and refreshes the chat.
    func postSpokenMessage(id: String, text: String) async throws {
        try await deliver(id: id, text: text, reply: nil, upload: nil)
        await refresh(force: true)
    }

    /// The share extension's one post (#5732): returns once the chat has it, or throws.
    /// `check` is its sign-in, run before the upload, before the post, and between them.
    func post(_ submission: ComposerSubmission, check: @escaping () throws -> Void) async throws {
        let text = submission.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let upload = submission.attachments.isEmpty ? nil : SendingUpload(attachments: submission.attachments)
        let id = postID(text: text, reply: nil, attachments: submission.attachments)
        try await deliver(id: id, text: text, reply: nil, upload: upload, check: check)
    }

    /// A post sent again unchanged keeps its id, so the server takes it once.
    private func postID(text: String, reply: ChannelReply?, attachments: [ComposerAttachment]) -> String {
        let key = ([reply?.id ?? "", text] + attachments.map(\.name)).joined(separator: "\n")
        let id = retry?.key == key ? retry!.id : UUID().uuidString.lowercased()
        retry = (key, id)
        return id
    }

    private func submit(id: String, text: String, reply: ChannelReply?, mentions: [ComposerMention], submission: ComposerSubmission?) {
        let upload = sendingUploads[id]
        Task {
            do {
                try await deliver(id: id, text: text, reply: reply, mentions: mentions, upload: upload)
                await refresh(force: true)
            } catch {
                sending.removeAll { $0.id == id }
                sendingUploads[id] = nil
                sendError = error.localizedDescription
                unsent = submission ?? ComposerSubmission(text: text, attachments: upload?.attachments ?? [], mentions: mentions)
                replying = reply
            }
        }
    }

    private func deliver(id: String, text: String, reply: ChannelReply?, mentions: [ComposerMention] = [], upload: SendingUpload?,
                         check: (() throws -> Void)? = nil) async throws {
        var body: [String: JSONValue] = ["text": .string(text), "id": .string(id)]
        if let replyId = reply?.id { body["replyTo"] = .string(replyId) }
        if !mentions.isEmpty { body["mentions"] = .array(mentions.map { .string($0.id) }) }
        if let upload {
            let group = try await SubmissionAdmission.prepare(check: check) {
                try await WorkspaceAPI.upload(
                    token: token, team: teamId, attachments: upload.attachments, progress: upload.progress)
            }
            body["upload"] = .string(group.groupId)
        }
        try Task.checkCancellation()
        try check?()
        _ = try await AgentChatAPI.send(
            "POST", "agent/conversations/\(channelId)/channel-messages",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: JSONValue.object(body))
        retry = nil
        if let botId {
            BotShareSuggestions.donate(botId: botId, name: title, provider: faces.first { $0.id == botId }?.agent?.provider, token: token)
        }
    }

    // MARK: - Members

    /// Who is in this chat: `agent/conversations/:id/participants`, as a Task's Share sheet reads it.
    func access<B: Encodable>(_ method: String, _ path: String = "participants", body: B? = JSONValue?.none) async throws -> SessionAccess {
        try await AgentChatAPI.access(method, path, body: body, token: token, teamId: teamId, sessionId: channelId)
    }

    func teamMembers() async throws -> [TeamMember] {
        try await NuphosAPI.teamMembers(token: token, teamId: teamId, includeRemoved: false)
    }

    /// The team's people and their Bots, to offer teammates' public ones.
    func teamDirectory() async throws -> [TeamDirectoryMember] {
        try await AgentChatAPI.teamDirectory(token: token, teamId: teamId)
    }

    /// Brings in one of the viewer's Bots or a teammate's public one; the server answers with who is here now.
    func addAgent(_ agentId: String) async throws {
        let data = try await AgentChatAPI.send(
            "POST", "agent/conversations/\(channelId)/agents",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: ["sessionId": agentId])
        agents = try JSONDecoder().decode(AgentsEnvelope.self, from: data).agents
    }

    func removeAgent(_ agentId: String) async throws {
        _ = try await AgentChatAPI.send(
            "DELETE", "agent/conversations/\(channelId)/agents/\(agentId)",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: JSONValue?.none)
        agents.removeAll { $0.sessionId == agentId }
    }
}
