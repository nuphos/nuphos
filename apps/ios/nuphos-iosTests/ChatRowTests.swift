import Foundation
import Testing
@testable import nuphos_ios

enum ChatRowTests {
    @MainActor @Test static func run() {
        rendersUploadedFilesWithoutTransportInstructions()
        preservesHistoricalImages()
        showsAPhotoSentBothWaysOnce()
        keepsFilesTheMessageDoesNotShow()
        leavesOutOneUploadPerPhoto()
        numbersAttachmentsInTheOrderSent()
        cardsDrawOnlyWhatTheMessageDoesNot()
        readsSentAndPersistedTransferUploads()
        preservesVerifiedSender()
        foldsDeliveredMessagesIntoEventLines()
        showsSteeredNoticesAsEventLines()
        showsAnsweredQuestionsInsteadOfTheirNotice()
        decodesSharedConversationPermissions()
        keepsThePlaceOfMessagesThatDoNotDecode()
        windowStartsAfterUnreadableMessages()
        groupsThinkingButNotNarration()
        streamsCodexThinkingIntoOneRun()
        foldsFinishedWorkUnderOneHeader()
        liftsThreadBadgesOutOfTheFold()
        keepsSecretRequestsOutOfTheFold()
        drawsNoToolRowForAQuestion()
        rendersReasoningMarkdown()
        keepsNarrationBetweenToolCalls()
        followsTheNewestRun()
        closesOutToolsThatNeverReportedBack()
        foldsTurnsThatWereCutShort()
        placesTimelineEventsBetweenMessages()
        anchorsAgentDownloadsToTheirTurn()
        repeatsNoFailureTheTranscriptShows()
        offersRetryOnlyForTheViewersLatestFailure()
        showsTheReasonOnlyOnTheFailedBubble()
        saysWhyAnAgentIsUnavailable()
        keepsAnIntegrationQuestionAsItsOwnRow()
        print("Chat row grouping, reasoning text, run following and tool timing passed")
    }

    private static func rendersUploadedFilesWithoutTransportInstructions() {
        let instruction = #"[The user uploaded 1 file(s) to the Nuphos file-transfer store (transfer group abc): report.pdf. To work with them, load the file-transfer skill and pull them into the sandbox: bash skills/file-transfer/scripts/transfer-pull.sh "$TEAM" abc ./uploads]"#
        var message = ChatMessage.user("Summarize this.")
        message.parts.append(.text(.init(text: instruction)))
        // The bubble shows the files themselves, so the instruction drops out of the text.
        #expect(message.displayText == "Summarize this.")
        #expect(message.parts.compactMap(TransferUpload.init) == [TransferUpload(groupId: "abc", files: [.init(fileName: "report.pdf")])])
        #expect(ChatMessage.user("Ordinary user text").parts.compactMap(TransferUpload.init).isEmpty)
        #expect(message.forWire.text.contains("transfer-pull.sh"))
        #expect(ChatMessage.user("Ordinary user text").displayText == "Ordinary user text")
    }

    private static func preservesHistoricalImages() {
        let url = "data:image/jpeg;base64,/9j/2Q=="
        for type in ["file", "image"] {
            for nameKey in ["filename", "fileName"] {
                let raw: [String: Any] = ["id": "photo", "role": "user", "parts": [
                    ["type": type, "mediaType": "image/jpeg", nameKey: "photo.jpg", "url": url]
                ]]
                let data = try! JSONSerialization.data(withJSONObject: raw)
                let stored = try! JSONDecoder().decode(ChatMessage.self, from: data)
                let expected = ChatPart.file(.init(mediaType: "image/jpeg", filename: "photo.jpg", url: url))
                #expect(stored.parts == [expected], "Both persisted image formats must render as images")
                var stream = UIStreamReducer(message: ChatMessage(role: .assistant, parts: []))
                let event = try! JSONDecoder().decode(JSONValue.self, from: JSONSerialization.data(withJSONObject: (raw["parts"] as! [[String: Any]])[0]))
                _ = stream.apply(event)
                #expect(stream.message.parts == [expected], "Streaming images use the same format compatibility")
                let optimistic = ChatMessage(id: "photo", role: .user, parts: [expected])
                let finished = RuntimeTranscript.reconcile(server: stored, local: optimistic)
                #expect(finished.parts == [expected], "Finishing a stream must not lose or duplicate images")
                var reopened: [ChatMessage] = []
                var base = 0
                RuntimeTranscript.adopt(snapshot: [stored], firstIndex: 0, messages: &reopened, baseIndex: &base)
                #expect(reopened.first?.parts == [expected], "Reopened history must retain images without local state")
                let wire = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(stored.forWire)) as! [String: Any]
                let part = (wire["parts"] as! [[String: Any]])[0]
                #expect(part["type"] as? String == "file" && part["filename"] as? String == "photo.jpg")
            }
        }
    }

    /// What the user's bubble draws for a message with these stored parts: its own photos, the names
    /// on its cards (all a card has once the upload is gone), the number each of those takes, the
    /// numbers of the photos, and the names Image #1, #2 and so on stand for.
    private static func shownAttachments(_ parts: [[String: Any]])
        -> (photos: [String], uploads: [[String]], refs: [AttachmentRefs.Ref], photoNumbers: [Int], order: [String]) {
        let raw: [String: Any] = ["id": "m", "role": "user", "parts": parts]
        let message = try! JSONDecoder().decode(ChatMessage.self, from: JSONSerialization.data(withJSONObject: raw))
        guard case .user(_, _, _, let images, _, let transfers)? = ChatRow.userRow(message, id: "m", messageId: "m") else { return ([], [], [], [], []) }
        let names = transfers.map { $0.cardFiles.map(\.fileName) }.filter { !$0.isEmpty }
        let refs = AttachmentRefs(photos: images.count, transfers: transfers)
        let photoNames = images.map { url in parts.first { $0["url"] as? String == url }?["fileName"] as? String ?? "" }
        let numbered = zip(refs.inlineRefs, photoNames).map { ($0, $1) } + refs.uploads.map { ($0.ref, $0.name) }
        let order = numbered.filter { $0.0.kind == .image }.sorted { $0.0.number < $1.0.number }.map(\.1)
        return (images, names, refs.uploads.map(\.ref), refs.inlineRefs.map(\.number), order)
    }

    private static func photo(_ name: String?, _ url: String = "data:image/jpeg;base64,eA==", type: String = "image") -> [String: Any] {
        var part = ["type": type, "mediaType": "image/jpeg", "url": url]
        part[type == "file" ? "filename" : "fileName"] = name
        return part
    }

    private static func uploaded(_ names: String...) -> [String: Any] {
        ["type": "transfer-upload", "groupId": "g1", "status": "ready", "files": names.map { ["fileName": $0] }]
    }

    private static func legacyUpload(_ names: String) -> [String: Any] {
        ["type": "text", "text": "[The user uploaded 1 file(s) to the Nuphos file-transfer store (transfer group g1): \(names). To work with them, load the file-transfer skill and pull them into the sandbox: bash skills/file-transfer/scripts/transfer-pull.sh \"$TEAM\" g1 ./uploads]"]
    }

    /// Android sends a photo inside the message and as an upload, which expires (#8846).
    private static func showsAPhotoSentBothWaysOnce() {
        let url = "data:image/jpeg;base64,eA=="
        for type in ["file", "image"] {
            for upload in [uploaded("garden.jpg"), legacyUpload("garden.jpg")] {
                let shown = shownAttachments([photo("garden.jpg", type: type), upload])
                #expect(shown.photos == [url], "The message's own copy stays: it is Image #1 and needs no upload")
                #expect(shown.uploads.isEmpty, "No card is left to show the photo again, or to say it expired")
                #expect(shown.refs.isEmpty, "One photo takes one number")
            }
        }
        #expect(shownAttachments([photo("garden, north.jpg"), legacyUpload("garden, north.jpg")]).uploads.isEmpty,
                "A legacy name with a comma is read as two files")
        #expect(shownAttachments([photo("garden.jpg"), uploaded(" garden.jpg ")]).uploads.isEmpty)
    }

    private static func keepsFilesTheMessageDoesNotShow() {
        let url = "data:image/jpeg;base64,eA=="
        let mixed = shownAttachments([photo("garden.jpg"), uploaded("garden.jpg", "notes.txt", "roof.jpg", "walk.mp4")])
        #expect(mixed.photos == [url])
        #expect(mixed.uploads == [["notes.txt", "roof.jpg", "walk.mp4"]], "The other files stay on the card")
        #expect(mixed.refs == [.init(.image, 2), .init(.video, 1)], "The photo is Image #1, so the next one is #2")
        #expect(shownAttachments([photo("garden.jpg")]).photos == [url])
        #expect(shownAttachments([uploaded("garden.jpg")]).uploads == [["garden.jpg"]], "The Desktop sends only the upload")
        for name in [nil, "Image", "garden.jpg"] {
            let shown = shownAttachments([photo(name), uploaded("roof.jpg")])
            #expect(shown.photos == [url] && shown.uploads == [["roof.jpg"]], "Nothing says the upload is this photo")
            #expect(shown.refs == [.init(.image, 2)])
        }
    }

    private static func leavesOutOneUploadPerPhoto() {
        let first = "data:image/jpeg;base64,eA==", second = "data:image/jpeg;base64,eQ=="
        let twoPhotos = shownAttachments([photo("Photo.jpg", first), photo("Photo.jpg", second), uploaded("Photo.jpg")])
        #expect(twoPhotos.photos == [first, second] && twoPhotos.uploads.isEmpty)
        #expect(shownAttachments([photo("Photo.jpg"), uploaded("Photo.jpg", "Photo.jpg")]).uploads == [["Photo.jpg"]])
        let unnamed = shownAttachments([photo(nil, first), photo("roof.jpg", second), uploaded("roof.jpg", "garden.jpg")])
        #expect(unnamed.photos == [first, second] && unnamed.uploads == [["garden.jpg"]])
        #expect(unnamed.refs == [.init(.image, 3)])
    }

    /// An image file whose type Android can't read is only uploaded, so it can come before a photo
    /// the message holds. `[Image #N]` counts the files as they were sent.
    private static func numbersAttachmentsInTheOrderSent() {
        let first = "data:image/jpeg;base64,eA==", second = "data:image/jpeg;base64,eQ=="
        for parts in [[uploaded("plan.png", "garden.jpg")], [uploaded("plan.png"), uploaded("garden.jpg")]] {
            let shown = shownAttachments([photo("garden.jpg")] + parts)
            #expect(shown.order == ["plan.png", "garden.jpg"], "Image numbers follow the order the files were sent")
            #expect(shown.photoNumbers == [2], "The message's own photo is the second image")
        }
        let twins = shownAttachments([photo("Photo.jpg", first), photo("Photo.jpg", second), uploaded("Photo.jpg", "plan.png", "Photo.jpg")])
        #expect(twins.photos == [first, second] && twins.photoNumbers == [1, 3], "Two photos of one name each keep their place")
        let alone = shownAttachments([photo("garden.jpg"), uploaded("plan.png")])
        #expect(alone.photoNumbers == [1] && alone.order == ["garden.jpg", "plan.png"], "A photo with no upload comes first")
    }

    /// The server answers with the whole group, the photo included.
    private static func cardsDrawOnlyWhatTheMessageDoesNot() {
        let files = [("1", "Photo.jpg", "ready"), ("2", "Photo.jpg", "ready"), ("3", "notes.txt", "ready"), ("4", "late.txt", "pending")]
        let raw: [String: Any] = ["groupId": "g1", "createdAt": "2026-12-29T00:00:00.000Z", "expiresAt": "2026-12-30T00:00:00.000Z",
                                  "files": files.map { ["id": $0.0, "fileName": $0.1, "status": $0.2] }]
        let group = try! JSONDecoder().decode(TransferDownloadGroup.self, from: JSONSerialization.data(withJSONObject: raw))
        #expect(TransferCard.files(of: [group], besides: ["Photo.jpg"]).map(\.id) == ["2", "3"])
        #expect(TransferCard.files(of: [group], besides: []).map(\.id) == ["1", "2", "3"])
    }

    private static func readsSentAndPersistedTransferUploads() {
        let upload = TransferUpload(groupId: "g1", files: [.init(fileName: "Photo.jpg", size: 2_600_000)])
        #expect(TransferUpload(upload.part) == upload, "The sent data-attachment part must read back")
        let wire = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(upload.part)) as! [String: Any]
        #expect(wire["type"] as? String == "data-attachment" && (wire["data"] as? [String: Any])?["type"] as? String == "transfer-upload")
        // The backend persists the bare part; reopened history must still find it.
        let persisted = try! JSONDecoder().decode(ChatPart.self, from: JSONSerialization.data(withJSONObject: wire["data"]!))
        #expect(TransferUpload(persisted) == upload, "The persisted transfer-upload part must read back")
        let failed = try! JSONDecoder().decode(ChatPart.self, from: JSONSerialization.data(withJSONObject: ["type": "transfer-upload", "groupId": "g2", "status": "error", "files": []]))
        #expect(TransferUpload(failed) == nil, "Failed uploads are not attachments")
        #expect(upload.instruction.contains("transfer group g1"))
    }

    /// As on the desktop, only server-attributed agent and resource messages
    /// leave the user's bubble; a mismatched sender type stays a bubble.
    private static func foldsDeliveredMessagesIntoEventLines() {
        func message(_ source: String, _ type: String, _ id: String, _ name: String, runtime: String? = nil) -> ChatMessage {
            var m = ChatMessage.user("First line\n\nDetails")
            var sender: [String: JSONValue] = ["type": .string(type), "id": .string(id), "displayName": .string(name)]
            if let runtime { sender["agentRuntime"] = .string(runtime) }
            m.metadata = .object(["version": .number(1), "source": .string(source), "sender": .object(sender)])
            return m
        }
        let agent = message("agent.thread", "agent", "s1", "Reviewer", runtime: "codex").event
        #expect(agent == .init(name: "Reviewer", logo: "logo-openai", text: "First line\n\nDetails", agentId: "s1", runtime: "codex"))
        #expect(message("agent.thread", "agent", "nuphos", "Nuphos").event?.logo == nil)
        #expect(message("agent.resource", "system", "GitHub", "GitHub").event?.logo == "logo-github")
        #expect(message("agent.resource", "system", "trigger:1", "Hourly scan").event?.logo == nil)
        #expect(message("agent.resource", "user", "github", "GitHub").event == nil)
        #expect(message("slack", "user", "u1", "Teammate").event == nil)
        // Only a resource sender named for a channel is a channel's wake-up notice.
        #expect(message("agent.resource", "system", "channel:c1", "Launch").event?.channelId == "c1")
        #expect(message("agent.resource", "system", "channel:", "Launch").event?.channelId == nil)
        #expect(message("agent.resource", "system", "GitHub", "GitHub").event?.channelId == nil)
        #expect(message("agent.thread", "agent", "channel:c1", "Launch").event?.channelId == nil)
        // A Slack channel's wake line names the channel and opens nothing: its record stays hidden (#3924).
        let slack = message("agent.resource", "system", "slack-channel:r1", "Slack #deploys").event
        #expect(slack?.name == "Slack #deploys" && slack?.channelId == nil)
        // A wake-up carries its newest post for the line: who, the first line, how many more.
        func wake(_ post: JSONValue) -> ChatMessage.Event? {
            var m = message("agent.resource", "system", "channel:c1", "Launch")
            if case .object(var fields) = m.metadata { fields["channelPost"] = post; m.metadata = .object(fields) }
            return m.event
        }
        let post = wake(.object(["id": .string("p7"), "text": .string("deploy failed"), "more": .number(2),
                                 "sender": .object(["type": .string("agent"), "id": .string("s9"), "displayName": .string("Reviewer"),
                                                    "agentRuntime": .string("codex")])]))?.post
        #expect(post?.id == "p7" && post?.text == "deploy failed" && post?.more == 2)
        #expect(post?.sender.name == "Reviewer" && post?.agentId == "s9" && post?.runtime == "codex")
        #expect(wake(.object(["id": .string("p7"), "text": .string("x")]))?.post == nil, "No count: today's line")
        #expect(message("agent.resource", "system", "channel:c1", "Launch").event?.post == nil)
    }

    /// The notice an answer wakes the agent with is read back for people:
    /// who answered what, with the card's own body and options, and no ids.
    private static func showsAnsweredQuestionsInsteadOfTheirNotice() {
        func notice(_ lines: [String], sender: String = "nuphos:decision") -> ChatMessage {
            var m = ChatMessage.user(lines.joined(separator: "\n"))
            m.metadata = .object(["version": .number(1), "source": .string("agent.resource"),
                                  "sender": .object(["type": .string("system"), "id": .string(sender), "displayName": .string("Nuphos")])])
            return m
        }
        let by = "Answered by: \"Sam \\\"S\\\" Rivera\", this conversation's owner: it is their own answer."
        let lines = [
            "Your question (requestId q1) was answered from the Inbox.", by,
            "Question: Which region?", "Context you gave: Two candidates.", "", "Answer:", "- cut short",
            "Options: us-east | eu-west", "Answer:", "- Which region? → eu-west",
            "About: 3f0c9d0e-1111-2222-3333-444455556666", "Continue the task with this answer.",
        ]
        // A conversation the question was only about has no card: the notice's own excerpt is shown.
        let about = AnsweredQuestion.all(notice(lines), in: [])
        #expect(about == [.init(name: "Sam \"S\" Rivera", question: "Which region?", answer: "eu-west",
                                     body: "Two candidates.\n\nAnswer:\n- cut short", options: ["us-east", "eu-west"],
                                     answered: about?.first?.answered)])
        #expect(about?.first?.picked == ["eu-west"])

        let input: JSONValue = .object([
            "question": .string("Release settings"), "body": .string("The whole body."),
            "questions": .array([
                .object(["question": .string("Which platforms?"), "options": .array([.string("Desktop"), .string("iOS, iPadOS"), .string("Android")]), "multiSelect": .bool(true)]),
                .object(["question": .string("Notes?"), "options": .array([.string("None")])]),
            ]),
        ])
        var call = ChatPart.ToolPart(toolCallId: "call-1", toolName: "request_user_decision", isDynamic: true, state: .outputAvailable, input: input)
        call.output = .object(["requestId": .string("q2")])
        let asked = ChatMessage(role: .assistant, parts: [.tool(call)], createdAt: Date(timeIntervalSince1970: 100))
        let several = notice([
            "Your question (requestId q2) was answered from the Inbox.", by, "Question: Release settings",
            "Context you gave: The whole", "Answer:", "- Which platforms? → iOS, iPadOS, Desktop", "- Notes? → Ship it", "on Friday.",
            "Continue the task with this answer.",
        ])
        let answered = AnsweredQuestion.all(several, in: [asked, several]) ?? []
        #expect(answered.map(\.question) == ["Which platforms?", "Notes?"])
        #expect(answered.map(\.answer) == ["iOS, iPadOS, Desktop", "Ship it\non Friday."])
        #expect(answered.allSatisfy { $0.body == "The whole body." && $0.asked == asked.createdAt })
        #expect(answered[0].picked == ["Desktop", "iOS, iPadOS"] && answered[1].picked.isEmpty)

        // Any other message, or the template from another sender, stays what it was.
        #expect(AnsweredQuestion.all(notice(["Your question (requestId q1) was withdrawn."]), in: []) == nil)
        #expect(AnsweredQuestion.all(notice(lines, sender: "github"), in: []) == nil)
    }

    /// A channel's notice steered into a running turn is the channel's event
    /// line, as when it starts its own turn; a person's steer stays a bubble.
    private static func showsSteeredNoticesAsEventLines() {
        func receipt(_ id: String, _ text: String, source: String, type: String, name: String) -> ChatPart {
            let sender: JSONValue = .object(["type": .string(type), "id": .string("s-\(id)"), "displayName": .string(name)])
            let metadata: JSONValue = .object(["version": .number(1), "source": .string(source), "sender": sender])
            return .data(.init(name: "steering", data: .object(["id": .string(id), "text": .string(text), "metadata": metadata])))
        }
        let message = ChatMessage(id: "m", role: .assistant, parts: [
            receipt("c", "New messages in a Nuphos channel.", source: "agent.resource", type: "system", name: "Nuphos channel"),
            receipt("p", "Stop there", source: "nuphos", type: "user", name: "Yuanlin"),
        ])
        let rows = ChatRow.assistantRows(message, live: false, lastApprovalCallId: nil)
        guard rows.count == 2, case .event("steering.c", let event) = rows[0], case .user("steering.p", "m", "Stop there", _, let sender, _) = rows[1] else {
            Issue.record("\(rows)")
            return
        }
        #expect(event.name == "Nuphos channel" && sender?.name == "Yuanlin")
    }

    private static func preservesVerifiedSender() {
        var canonical = ChatMessage.user("Hello")
        canonical.metadata = .object(["version": .number(1), "sender": .object([
            "type": .string("user"), "id": .string("teammate"), "displayName": .string("Teammate"),
            "avatarURL": .string("https://lh3.googleusercontent.com/profile")
        ])])
        #expect(canonical.sender?.name == "Teammate" && canonical.sender?.avatar != nil)
        var local = canonical
        local.metadata = .object(["version": .number(1), "sender": .object(["displayName": .string("Unverified")])])
        var messages = [local]
        RuntimeTranscript.userTurn([canonical], messages: &messages)
        #expect(messages.count == 1 && messages[0].metadata == canonical.metadata)
        for bad in ["https://evil.example/avatar", "http://lh3.googleusercontent.com/avatar", "https://lh3.googleusercontent.com.evil.example/avatar", "https://user@lh3.googleusercontent.com/avatar", "https://lh3.googleusercontent.com:444/avatar"] {
            canonical.metadata = .object(["version": .number(1), "sender": .object(["displayName": .string("Teammate"), "avatarURL": .string(bad)])])
            #expect(canonical.sender?.avatar == nil)
        }
        // A photo uploaded to the signed-in backend, a user's or an agent token's.
        let api = URL(string: "https://api.nuphos.ai")!
        let uploaded = "https://api.nuphos.ai/avatars/\(String(repeating: "a", count: 24))/\(String(repeating: "b", count: 64)).webp"
        #expect(ChatMessage.Sender(name: "Grok Bot", avatarURL: uploaded, apiBase: api).avatar != nil)
        for bad in [uploaded + "?x=1", uploaded.replacingOccurrences(of: "api.nuphos.ai", with: "evil.example"), "https://api.nuphos.ai/avatars/x.webp", "https://api.nuphos.ai/teams/a/avatar.webp"] {
            #expect(ChatMessage.Sender(name: "Grok Bot", avatarURL: bad, apiBase: api).avatar == nil)
        }
        canonical.metadata = nil
        #expect(canonical.sender == nil)
        // An agent token's message names the bot and the user it acts for.
        canonical.metadata = .object(["version": .number(1), "source": .string("nuphos"), "sender": .object([
            "type": .string("agent"), "id": .string("token"), "displayName": .string("Grok Bot"),
            "onBehalfOf": .object(["id": .string("u1"), "displayName": .string("Yuanlin Lin")])
        ])])
        #expect(canonical.sender?.name == "Grok Bot · via Yuanlin Lin" && canonical.event == nil)
    }

    private static func keepsThePlaceOfMessagesThatDoNotDecode() {
        // #1150: a message without an id, or with a role the app does not know, doesn't fail the rest.
        // #1762: it keeps its place, so list index + messagesFirstIndex is still the server position.
        let json = #"{"messagesFirstIndex":10,"messages":[{"id":"a","role":"user","parts":[]},{"role":"user","parts":[]},{"id":"c","role":"tool","parts":[]},"oops",{"id":"d","role":"assistant","parts":[]}]}"#
        let detail = try! JSONDecoder().decode(AgentConversationDetail.self, from: Data(json.utf8))
        #expect(detail.messages.map(\.id) == ["a", "unreadable-message-11", "unreadable-message-12", "unreadable-message-13", "d"])
        #expect(detail.messages.map(\.isUnreadable) == [false, true, true, true, false])
        #expect(detail.messages.filter(\.isUnreadable).allSatisfy { $0.role == .system && $0.parts.isEmpty })
    }

    private static func windowStartsAfterUnreadableMessages() {
        func user(_ id: String) -> ChatMessage { ChatMessage(id: id, role: .user, parts: []) }
        func reply(_ id: String) -> ChatMessage { ChatMessage(id: id, role: .assistant, parts: []) }
        func ids(_ window: (messages: [ChatMessage], baseIndex: Int)) -> [String] { window.messages.map(\.id) }

        // Nothing unreadable: the window is what it always was.
        let plain = [user("a"), reply("b"), user("c"), reply("d")]
        #expect(ids(ChatMessage.transcriptWindow(plain, base: 10, full: false)) == ["c", "d"])
        #expect(ChatMessage.transcriptWindow(plain, base: 10, full: false).baseIndex == 12)
        #expect(ids(ChatMessage.transcriptWindow(plain, base: 10, full: true)) == ["a", "b", "c", "d"])
        #expect(ChatMessage.transcriptWindow(plain, base: 10, full: true).baseIndex == 10)

        // Before the last user message: the window starts at that message, at its server position.
        let before = [user("a"), .unreadable(at: 11), reply("b"), user("c")]
        #expect(ids(ChatMessage.transcriptWindow(before, base: 10, full: false)) == ["c"])
        #expect(ChatMessage.transcriptWindow(before, base: 10, full: false).baseIndex == 13)
        // A full resend still leaves out the placeholder and what the server keeps before it.
        #expect(ids(ChatMessage.transcriptWindow(before, base: 10, full: true)) == ["b", "c"])
        #expect(ChatMessage.transcriptWindow(before, base: 10, full: true).baseIndex == 12)

        // After the last user message: the window starts after the placeholder.
        let after = [user("a"), .unreadable(at: 11), reply("b")]
        #expect(ids(ChatMessage.transcriptWindow(after, base: 10, full: false)) == ["b"])
        #expect(ChatMessage.transcriptWindow(after, base: 10, full: false).baseIndex == 12)
    }

    private static func decodesSharedConversationPermissions() {
        let decoder = JSONDecoder()
        let member = try! decoder.decode(AgentConversationDetail.self, from: Data(#"{"messages":[],"isOwner":false,"readOnly":false}"#.utf8))
        #expect(member.isOwner == false && member.readOnly == false)
        let shared = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"shared","isOwner":false,"readOnly":false}"#.utf8))
        #expect(!shared.canManage)
        let owner = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"owned","isOwner":true,"readOnly":false}"#.utf8))
        #expect(owner.canManage)
        // #3686: someone else in a Task archives it for themselves; an older server says only the owner may.
        #expect(owner.canArchive && !shared.canArchive)
        let archiving = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"shared","isOwner":false,"canManage":false,"canArchive":true}"#.utf8))
        #expect(archiving.canArchive && !archiving.canManage)
        let archivingDetail = try! decoder.decode(AgentConversationDetail.self, from: Data(#"{"messages":[],"isOwner":false,"canArchive":true}"#.utf8))
        #expect(archivingDetail.canArchive == true && member.canArchive == nil)
        let missing = try! decoder.decode(AgentConversationDetail.self, from: Data(#"{"messages":[]}"#.utf8))
        #expect(missing.isOwner == nil)
        // #1691: a conversation with a face is a Bot; a chat with one is still a chat.
        let bot = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"b","avatar":"07-ada"}"#.utf8))
        #expect(bot.isBot && bot.avatar == "07-ada")
        #expect(!owner.isBot)
        let chat = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"c","kind":"channel","avatar":"07-ada"}"#.utf8))
        #expect(!chat.isBot)
        // A chat whose one other member is an agent with a face is that Bot's 1:1.
        let face = #"{"id":"b","name":"Ada","agent":{"avatar":"07-ada"}}"#
        let oneToOne = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"c","kind":"channel","faces":[\#(face)]}"#.utf8))
        #expect(oneToOne.botId == "b")
        let group = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"g","kind":"channel","faces":[\#(face),{"id":"u","name":"Kim"}]}"#.utf8))
        #expect(group.botId == nil)
        let task = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"t","kind":"channel","faces":[{"id":"a","name":"Task","agent":{}}]}"#.utf8))
        #expect(task.botId == nil)
        let previewed = try! decoder.decode(AgentConversation.self, from: Data(#"{"sessionId":"c","kind":"channel","lastMessage":{"text":"Will do","from":"Kim"}}"#.utf8))
        #expect(previewed.lastMessage == .init(text: "Will do", from: "Kim") && oneToOne.lastMessage == nil)
    }

    private static func repeatsNoFailureTheTranscriptShows() {
        let signIn = "This agent’s sign-in is no longer valid, so it could not start the turn. Sign it in again, ask its owner to, or switch to another runtime, then resend your message."
        let failed = ChatMessage(id: "m", role: .assistant, parts: [interrupted(.error, signIn)])
        // The turn's own stream error repeats the interruption, so it is hidden…
        #expect(ChatRow.shownFailure(in: [failed]) == signIn)
        // …but a later upload failure is a different error and stays visible.
        #expect(ChatRow.shownFailure(in: [failed]) != "Upload failed: The network connection was lost.")
        let stopped = ChatMessage(id: "s", role: .assistant, parts: [interrupted(.cancelled, "The turn was stopped before the agent finished.")])
        #expect(ChatRow.shownFailure(in: [stopped]) == nil)
        #expect(ChatRow.shownFailure(in: [failed, .user("retry")]) == nil)
    }

    private static func offersRetryOnlyForTheViewersLatestFailure() {
        let asked = ChatMessage.user("Deploy the API")
        let failed = ChatMessage(id: "f", role: .assistant, parts: [.text(.init(text: "Starting", state: .done)), interrupted(.error, "The agent could not start.")])
        let offered = ChatRow.failedTurn(in: [asked, failed], userId: "me", foreignChat: false)
        #expect(offered?.rowId == "interrupted.f.int" && offered?.prompt == "Deploy the API")
        let timedOut = ChatMessage(id: "t", role: .assistant, parts: [interrupted(.timeout, "Timed out.")])
        #expect(ChatRow.failedTurn(in: [asked, timedOut], userId: "me", foreignChat: false) != nil)
        // A stopped turn, a later prompt, or an earlier failure offers nothing.
        let stopped = ChatMessage(id: "s", role: .assistant, parts: [interrupted(.cancelled, "Stopped.")])
        #expect(ChatRow.failedTurn(in: [asked, stopped], userId: "me", foreignChat: false) == nil)
        #expect(ChatRow.failedTurn(in: [asked, failed, .user("again")], userId: "me", foreignChat: false) == nil)
        // Resending only the text of a prompt with files would ask something else.
        let withFile = ChatMessage(role: .user, parts: [.text(.init(text: "Read this", state: .done)), .file(.init(mediaType: "image/jpeg", filename: "a.jpg", url: "data:,"))])
        #expect(ChatRow.failedTurn(in: [withFile, failed], userId: "me", foreignChat: false) == nil)
        // A teammate's prompt is never resent by someone else.
        var theirs = ChatMessage.user("Deploy the API")
        theirs.metadata = .object(["sender": .object(["type": .string("user"), "id": .string("kim"), "displayName": .string("Kim")])])
        #expect(ChatRow.failedTurn(in: [theirs, failed], userId: "me", foreignChat: false) == nil)
        #expect(ChatRow.failedTurn(in: [theirs, failed], userId: "kim", foreignChat: true)?.prompt == "Deploy the API")
        #expect(ChatRow.failedTurn(in: [asked, failed], userId: "me", foreignChat: true) == nil)
        // Copy reports the headline, the error and its time; a stopped line has none.
        let headline = String(localized: "Turn failed.")
        #expect(ChatRow.failureReport(rowId: "interrupted.f.int", in: [asked, failed]) == "\(headline)\nThe agent could not start.\n2026-01-01T00:00:00.000Z")
        #expect(ChatRow.failureReport(rowId: "interrupted.s.int", in: [asked, stopped]) == nil)
    }

    @MainActor private static func showsTheReasonOnlyOnTheFailedBubble() {
        let session = ChatSession(token: "token", teamId: "team", sessionId: "unsent")
        session.seedErrorForTesting("The network connection was lost.")
        session.unsent = [ComposerSubmission(text: "Deploy the API", attachments: [])]
        // The bubble carries the reason, so no second error line repeats it.
        let unsent = ChatRow.rows(for: session)
        #expect(unsent.contains(.failed(error: "The network connection was lost.")))
        #expect(!unsent.contains { if case .hint(id: "error", _, _) = $0 { true } else { false } })
        // Without an unsent message the error still shows as its own line.
        session.unsent = []
        let shown = ChatRow.rows(for: session)
        #expect(!shown.contains { if case .failed = $0 { true } else { false } })
        #expect(shown.contains(.hint(id: "error", text: "The network connection was lost.", isError: true)))
    }

    /// #8830: a connected computer without the agent says why, before a send and instead of a refusal's "offline".
    @MainActor private static func saysWhyAnAgentIsUnavailable() {
        let reason = "Codex is not installed on this computer."
        let local = try! JSONDecoder().decode(RuntimeInstance.Local.self, from: Data(#"{"ownerUserId":"u1","deviceId":"studio","deviceLabel":"Studio Mac","signedIn":true,"online":false,"probeError":"Codex is not installed on this computer."}"#.utf8))
        let presence = ComputerPresence.of(local, devices: [])
        let session = ChatSession(token: "token", teamId: "team", sessionId: "gone")
        let why = ChatRow.hint(id: "runtime-offline", text: reason, isError: true)
        #expect(ChatRow.rows(for: session, presence: presence).contains(why))
        session.seedErrorForTesting(AgentChatAPI.Conflict.runtimeOffline.localizedDescription)
        #expect(ChatRow.rows(for: session, presence: presence).contains(why))
    }

    /// An end-to-end encrypted team's call holds a chart's rows as one text.
    @Test static func aChartDrawsWithItsRowsAsOneText() {
        func card(_ data: JSONValue) -> ToolCard? {
            var call = ChatPart.ToolPart(toolCallId: "c", toolName: "render_chart", isDynamic: true, state: .outputAvailable)
            call.input = .object(["type": .string("bar"), "title": .string("Trip"), "xKey": .string("item"), "data": data,
                                  "series": .array([.object(["key": .string("eur")])])])
            return ToolCard(call)
        }
        let text = #"[{"item":"Hotel","eur":240}]"#

        #expect(card(.string(text)) != nil)
        #expect(card(.string(text)) == JSONValue.parse(text).flatMap(card))
    }

    @MainActor private static func keepsAnIntegrationQuestionAsItsOwnRow() {
        var ask = ChatPart.ToolPart(toolCallId: "ask", toolName: "Request user decision", isDynamic: true, state: .outputAvailable)
        ask.input = .object(["category": .string("integration"), "providers": .array([.string("trello")]), "question": .string("Connect Trello?")])
        let message = ChatMessage(id: "m", role: .assistant, parts: [tool("a"), tool("b"), .tool(ask), tool("c")])
        let rows = ChatRow.assistantRows(message, live: false, lastApprovalCallId: nil)

        // Grouped with the calls around it, the question would hide in a collapsed run.
        #expect(rows.contains { if case .tool(_, _, let t, _) = $0 { t.toolCallId == "ask" } else { false } })
        #expect(!rows.contains { if case .toolRun(_, _, let items, _) = $0 { items.contains { $0.tool?.toolCallId == "ask" } } else { false } })
    }

    private static func tool(_ id: String, state: ChatPart.ToolPart.State = .outputAvailable) -> ChatPart {
        var part = ChatPart.ToolPart(toolCallId: id, toolName: "bash", isDynamic: false, state: state)
        part.input = .object(["command": .string("ls")])
        return .tool(part)
    }

    private static func thought(_ text: String) -> ChatPart { .reasoning(.init(text: text, state: .done)) }
    private static func text(_ text: String, streaming: Bool = false) -> ChatPart {
        .text(.init(text: text, state: streaming ? .streaming : .done))
    }

    private static func interrupted(_ reason: ChatPart.TurnInterruptedPart.Reason, _ message: String) -> ChatPart {
        .turnInterrupted(.init(id: "int", reason: reason.rawValue, message: message, createdAt: "2026-01-01T00:00:00.000Z"))
    }

    @MainActor @Test static func sharedStreamRows() throws {
        struct Example: Decodable {
            let name: String
            let events: [JSONValue]
            let rows: [String]
        }
        let apps = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let file = apps.appending(path: "android/app/src/test/resources/stream-rows.json")
        let examples = try JSONDecoder().decode([Example].self, from: Data(contentsOf: file))
        #expect(!examples.isEmpty)
        for example in examples {
            var reducer = UIStreamReducer(message: ChatMessage(id: "m", role: .assistant, parts: []))
            for event in example.events { _ = reducer.apply(event) }
            let rows = ChatRow.assistantRows(reducer.message, live: true, lastApprovalCallId: nil)
            #expect(shape(rows) == example.rows, "\(example.name)")
        }
    }

    private static func shape(_ rows: [ChatRow]) -> [String] {
        rows.map { row in
            switch row {
            case .assistantText(_, _, let text, _): "text:\(text)"
            case .reasoning: "thinking"
            case .toolRun(_, _, let items, _):
                "run:" + items.map { $0.tool.map { "tool.\($0.toolCallId)" } ?? "thinking" }.joined(separator: ",")
            case .work(_, let inner, _): "work[" + shape(inner).joined(separator: " ") + "]"
            case .tool(_, _, let part, _): "tool.\(part.toolCallId)"
            case .hint(_, let text, _): "hint:\(text)"
            default: "other"
            }
        }
    }

    private static func groupsThinkingButNotNarration() {
        let message = ChatMessage(id: "m", role: .assistant, parts: [
            text("Running plan #522."),
            tool("a"), thought("**Reading for new output**"), tool("b"),
            thought("**Will create monitoring script**"),
            text("DNS replicas are ready."),
            thought("**Fetching session JSON**"),
            tool("c"), .stepStart, thought("**Preparing timer checker**"), tool("d", state: .inputAvailable),
            text("兩", streaming: true),
        ])
        let rows = ChatRow.assistantRows(message, live: true, lastApprovalCallId: nil)
        #expect(shape(rows) == [
            "text:Running plan #522.",
            "run:tool.a,thinking,tool.b",
            "thinking",
            "text:DNS replicas are ready.",
            "thinking",
            "run:tool.c,thinking,tool.d",
            "text:兩",
        ], "\(shape(rows))")
        #expect(Set(rows.map(\.id)).count == rows.count)
    }

    private static func streamsCodexThinkingIntoOneRun() {
        var reducer = UIStreamReducer(message: ChatMessage(id: "m", role: .assistant, parts: []))
        let frames = [
            #"{"type":"tool-input-available","toolCallId":"a","toolName":"bash","input":{"command":"ls"}}"#,
            #"{"type":"tool-output-available","toolCallId":"a","output":"ok"}"#,
            #"{"type":"reasoning-delta","delta":"**Inspect**"}"#,
            #"{"type":"reasoning-delta","delta":" the result"}"#,
            #"{"type":"tool-input-available","toolCallId":"b","toolName":"bash","input":{"command":"ls"}}"#,
            #"{"type":"tool-output-available","toolCallId":"b","output":"ok"}"#,
            #"{"type":"reasoning-delta","delta":"**Verify**"}"#,
            #"{"type":"tool-input-available","toolCallId":"c","toolName":"bash","input":{"command":"ls"}}"#,
        ]
        for frame in frames { _ = reducer.apply(JSONValue.parse(frame)!) }
        let rows = ChatRow.assistantRows(reducer.message, live: true, lastApprovalCallId: nil)
        #expect(shape(rows) == ["run:tool.a,thinking,tool.b,thinking,tool.c"], "\(shape(rows))")
        guard case .toolRun(_, _, _, let live) = rows[0] else { Issue.record(); return }
        #expect(live)
    }

    /// Narration between two tool calls is its own row, not swallowed into
    /// the run around it — what the transcript looked like it was doing when
    /// the answers between tool rows came out blank.
    private static func keepsNarrationBetweenToolCalls() {
        let message = ChatMessage(id: "m", role: .assistant, parts: [
            tool("a"), text("Checking the signatures."), tool("b"), text("Renaming the helper."),
        ])
        let rows = ChatRow.assistantRows(message, live: true, lastApprovalCallId: nil)
        #expect(
            shape(rows) == ["run:tool.a", "text:Checking the signatures.", "run:tool.b", "text:Renaming the helper."],
            "narration between tool calls must stay at top level, got \(shape(rows))"
        )
    }

    private static func foldsFinishedWorkUnderOneHeader() {
        let message = ChatMessage(id: "m", role: .assistant, parts: [
            tool("a"), thought("check"), tool("b"),
            text("Halfway there."),
            tool("c"),
            text("Done."),
        ])
        let rows = ChatRow.assistantRows(message, live: false, lastApprovalCallId: nil)
        #expect(shape(rows) == [
            "work[run:tool.a,thinking,tool.b text:Halfway there. run:tool.c]",
            "text:Done.",
        ], "\(shape(rows))")
        guard case .work(_, let inner, _) = rows[0] else { Issue.record(); return }
        #expect(inner.reduce(0) { $0 + ChatRow.workSteps($1) } == 3)
    }

    /// A thread badge stays visible but no longer splits the turn into
    /// several folds that each repeat the whole turn's duration.
    private static func liftsThreadBadgesOutOfTheFold() {
        func badge(_ id: String) -> ChatPart {
            .tool(ChatPart.ToolPart(
                toolCallId: id, toolName: "send_message_to_thread", isDynamic: false, state: .outputAvailable,
                input: .object(["threadId": .string("00000000-0000-4000-8000-000000000001")])
            ))
        }
        let message = ChatMessage(id: "m", role: .assistant, parts: [
            tool("a"), badge("msg1"), tool("b"), badge("msg2"), tool("c"),
            text("Done."),
        ])
        let rows = ChatRow.assistantRows(message, live: false, lastApprovalCallId: nil)
        #expect(shape(rows) == [
            "work[run:tool.a run:tool.b run:tool.c]",
            "tool.msg1", "tool.msg2",
            "text:Done.",
        ], "\(shape(rows))")
    }

    /// A question is answered from the Inbox and shown as its answered line, as Desktop draws it
    /// as its card: never a "Question" tool row of its own. A failed call keeps its row.
    private static func drawsNoToolRowForAQuestion() {
        func drawsRow(_ input: [String: JSONValue], state: ChatPart.ToolPart.State = .outputAvailable, error: String? = nil) -> Bool {
            var call = ChatPart.ToolPart(toolCallId: "ask", toolName: "request_user_decision", isDynamic: true, state: state,
                                         input: .object(input.merging(["label": .string("Ask which symptom")]) { a, _ in a }))
            call.errorText = error
            let message = ChatMessage(id: "m", role: .assistant, parts: [.text(.init(text: "One question first.", state: .done)), .tool(call)])
            return ChatRow.assistantRows(message, live: false, lastApprovalCallId: nil).contains { if case .tool = $0 { return true }; return false }
        }
        let choice: [String: JSONValue] = ["category": .string("preference"), "question": .string("Which symptom?"),
                                           "options": .array([.string("Blank screen"), .string("Late content")])]
        #expect(!drawsRow(choice))
        #expect(!drawsRow(choice, state: .inputAvailable))
        #expect(!drawsRow(choice, state: .outputError, error: String(localized: "Interrupted before the tool finished.")))
        #expect(drawsRow(choice, state: .outputError, error: "Request failed"))
        #expect(drawsRow(["category": .string("integration"), "question": .string("Connect GitHub?"),
                               "providers": .array([.string("github")])]))
        #expect(drawsRow(["category": .string("credential"), "secretName": .string("OPENAI_API_KEY"),
                               "question": .string("Paste your key")]))
    }

    /// A secret request is its secure input card, never a folded tool row,
    /// even when the runtime names the call by its display title.
    private static func keepsSecretRequestsOutOfTheFold() {
        func ask(_ input: [String: JSONValue], output: JSONValue? = nil) -> ChatPart.ToolPart {
            var part = ChatPart.ToolPart(
                toolCallId: "ask", toolName: "Open a secure input for the OpenAI key", isDynamic: false, state: .outputAvailable,
                input: .object(input)
            )
            part.output = output
            return part
        }
        let secret = ask(["category": .string("credential"), "secretName": .string("OPENAI_API_KEY"), "question": .string("Paste your key")],
                         output: .object(["requestId": .string("req-1")]))
        #expect(secret.secretRequest?.name == "OPENAI_API_KEY")
        #expect(secret.secretRequest?.reason == "Paste your key")
        #expect(secret.decisionRequestId == "req-1")
        #expect(secret.kind == .question)
        #expect(ask(["category": .string("credential"), "secretName": .string("1BAD")]).secretRequest == nil)
        // The backend takes ASCII names only.
        #expect(ask(["category": .string("credential"), "secretName": .string("CLÉ")]).secretRequest == nil)
        #expect(ask(["category": .string("approval"), "secretName": .string("KEY")]).secretRequest == nil)
        #expect(ask(["category": .string("credential"), "secretName": .string("KEY")]).decisionRequestId == "ask")

        // Sealed for a connector only as the backend reads it: `true`, and never a form.
        #expect(ask(["category": .string("credential"), "secretName": .string("MCP_API_KEY"), "forConnector": .bool(true)]).secretRequest?.forConnector == true)
        #expect(secret.secretRequest?.forConnector == false)
        #expect(ask(["category": .string("credential"), "secretName": .string("MCP_API_KEY"), "forConnector": .string("true")]).secretRequest?.forConnector == false)
        #expect(ask(["category": .string("credential"), "secretName": .string("MCP_API_KEY"), "forConnector": .bool(true),
                     "fields": .array([.object(["name": .string("ID"), "label": .string("ID")])]), "site": .string("www.clinic.example")])
            .secretRequest?.forConnector == false)

        // A website form's details: several labeled fields and the site they are entered on.
        func field(_ name: String, _ label: String) -> JSONValue { .object(["name": .string(name), "label": .string(label)]) }
        func form(_ fields: [JSONValue], site: JSONValue? = .string("www.clinic.example")) -> ChatPart.ToolPart {
            var input: [String: JSONValue] = ["category": .string("credential"), "secretName": .string("CLINIC_LOOKUP"), "fields": .array(fields)]
            input["site"] = site
            return ask(input)
        }
        let details = form([field("NATIONAL_ID", " National ID number "), field("BIRTH_DATE", "Date of birth (YYYY-MM-DD)")])
        #expect(details.secretRequest?.name == "CLINIC_LOOKUP")
        #expect(details.secretRequest?.fields == [
            .init(name: "NATIONAL_ID", label: "National ID number"),
            .init(name: "BIRTH_DATE", label: "Date of birth (YYYY-MM-DD)"),
        ])
        #expect(details.secretRequest?.site == "www.clinic.example")
        #expect(details.kind == .question)
        // Fields or a site it cannot trust leave the one masked input, never a looser card.
        let id = field("NATIONAL_ID", "National ID number")
        for untrusted in [
            form([id], site: nil), form([id], site: .string("https://www.clinic.example/lookup")), form([id], site: .string("clinic")),
            form([id], site: .string("WWW.Clinic.Example")), form([id], site: .string("www.clinic.example:0")),
            form([]), form([field("../x", "ID")]), form([field("ID", " ")]), form([id, id]),
            form((0..<7).map { field("F\($0)", "x") }),
        ] {
            #expect(untrusted.secretRequest?.name == "CLINIC_LOOKUP")
            #expect(untrusted.secretRequest?.fields == nil && untrusted.secretRequest?.site == nil)
        }
        #expect(form([id], site: .string("localhost:5199")).secretRequest?.site == "localhost:5199")
        // Every client reads a reply that opens as a single secret's does as the request's saved answer.
        let reply = ChatPart.ToolPart.secretFieldsSavedReply("CLINIC_LOOKUP", saved: [
            (name: "NATIONAL_ID", path: "/runtime/nuphos-secret-a/0/NATIONAL_ID"),
            (name: "BIRTH_DATE", path: "/runtime/nuphos-secret-b/0/BIRTH_DATE"),
        ])
        #expect(reply.hasPrefix(ChatPart.ToolPart.secretSavedReply("CLINIC_LOOKUP")))
        #expect(reply.split(separator: "\n").dropFirst() == [
            "NATIONAL_ID: /runtime/nuphos-secret-a/0/NATIONAL_ID", "BIRTH_DATE: /runtime/nuphos-secret-b/0/BIRTH_DATE",
        ])

        let message = ChatMessage(id: "m", role: .assistant, parts: [tool("a"), tool("b"), .tool(secret), text("Use the card below.")])
        let rows = ChatRow.assistantRows(message, live: false, lastApprovalCallId: nil)
        #expect(shape(rows) == ["work[run:tool.a,tool.b]", "tool.ask", "text:Use the card below."], "\(shape(rows))")
    }

    private static func rendersReasoningMarkdown() {
        let summary = "**Reading for new output**\n\nI'll poll the **job** again."
        #expect(ReasoningText.headline(summary) == "Reading for new output")
        #expect(ReasoningText.headline("\n  \n## Plan `next` step\nbody") == "Plan next step")
        #expect(ReasoningText.headline("   ") == nil)
        let rendered = String(ReasoningText.attributed(summary).characters)
        #expect(rendered == "Reading for new output\n\nI'll poll the job again.", Comment(rawValue: rendered))
    }

    /// Every ending gives a tool a `completedAt`, so its row stops spinning
    /// and shows a real time instead of counting up forever.
    private static func closesOutToolsThatNeverReportedBack() {
        var approved = ChatMessage(id: "m", role: .assistant, parts: [tool("a", state: .approvalResponded)])
        approved.finalizeIncompleteTools()
        guard case .tool(let settled) = approved.parts[0] else { Issue.record(); return }
        #expect(settled.state == .outputError, "\(settled.state)")
        #expect(settled.completedAt != nil)

        for ending in ["tool-output-denied", "tool-input-error"] {
            var reducer = UIStreamReducer(message: ChatMessage(id: "m", role: .assistant, parts: []))
            _ = reducer.apply(.object([
                "type": .string("tool-input-start"), "toolCallId": .string("a"),
                "toolName": .string("bash"), "emittedAt": .number(1_000),
            ]))
            _ = reducer.apply(.object([
                "type": .string(ending), "toolCallId": .string("a"), "emittedAt": .number(3_000),
            ]))
            guard case .tool(let part) = reducer.message.parts[0] else { Issue.record(); continue }
            #expect(part.startedAt == 1_000, "\(ending)")
            #expect(part.completedAt == 3_000, "\(ending): \(String(describing: part.completedAt))")
        }
    }

    /// A turn that timed out, failed or was stopped folds its work like any
    /// other finished turn — the notice telling the user what happened is what
    /// stays out in the open.
    private static func foldsTurnsThatWereCutShort() {
        let timedOut = ChatMessage(id: "m", role: .assistant, parts: [
            text("Checking."), tool("a"), tool("b"), interrupted(.timeout, "The agent runtime did not respond in time."),
        ])
        let rows = ChatRow.assistantRows(timedOut, live: false, lastApprovalCallId: nil)
        #expect(
            shape(rows) == ["work[text:Checking. run:tool.a,tool.b]", "hint:The agent runtime did not respond in time."],
            "an interrupted turn must fold with the notice outside, got \(shape(rows))"
        )

        let live = ChatRow.assistantRows(timedOut, live: true, lastApprovalCallId: nil)
        #expect(
            shape(live) == ["text:Checking.", "run:tool.a,tool.b", "hint:The agent runtime did not respond in time."],
            "a live turn must stay expanded, got \(shape(live))"
        )

        let answered = ChatMessage(id: "m", role: .assistant, parts: [
            tool("a"), tool("b"), text("Here is what I got."), interrupted(.error, "Runtime failure."),
        ])
        #expect(
            shape(ChatRow.assistantRows(answered, live: false, lastApprovalCallId: nil))
                == ["work[run:tool.a,tool.b]", "text:Here is what I got.", "hint:Runtime failure."],
            "a final answer belongs outside the fold with the notice"
        )

        var stopped = ChatMessage(id: "m", role: .assistant, parts: [text("On it."), tool("a"), tool("b")])
        stopped.stoppedByUser = true
        #expect(
            shape(ChatRow.assistantRows(stopped, live: false, lastApprovalCallId: nil))
                == ["work[text:On it. run:tool.a,tool.b]"],
            "a stopped turn folds too, got \(shape(ChatRow.assistantRows(stopped, live: false, lastApprovalCallId: nil)))"
        )
    }

    private static func followsTheNewestRun() {
        #expect(RuntimeTranscript.runToFollow(active: "next", attached: "quiet", stopped: nil) == "next")
        #expect(RuntimeTranscript.runToFollow(active: "next", attached: nil, stopped: nil) == "next")
        #expect(RuntimeTranscript.runToFollow(active: "same", attached: "same", stopped: nil) == nil)
        #expect(RuntimeTranscript.runToFollow(active: nil, attached: "quiet", stopped: nil) == nil)
        #expect(RuntimeTranscript.runToFollow(active: "stopped", attached: nil, stopped: "stopped") == nil)
    }

    private static func placesTimelineEventsBetweenMessages() {
        let at = { (seconds: TimeInterval, text: String) in ChatRow.TimelineEvent(at: Date(timeIntervalSince1970: seconds), text: text) }
        let dates: [Date?] = [Date(timeIntervalSince1970: 1), Date(timeIntervalSince1970: 3), nil]
        let placed = ChatRow.placeTimeline([at(0.5, "early"), at(2, "mid"), at(9, "late")], messageDates: dates, hasEarlier: false)
        #expect(placed.before[0]?.map(\.text) == ["early"])
        #expect(placed.before[1]?.map(\.text) == ["mid"])
        #expect(placed.before[2] == nil && placed.trailing.map(\.text) == ["late"],
                     "A message still being written is not compared; the event stays put when it gets its time")
        #expect(ChatRow.placeTimeline([at(9, "late")], messageDates: Array(dates.prefix(2)), hasEarlier: false).trailing.count == 1)
        #expect(ChatRow.placeTimeline([at(0.5, "early")], messageDates: dates, hasEarlier: true).before.isEmpty,
                     "An event older than the loaded page waits for earlier history")
    }

    private static func anchorsAgentDownloadsToTheirTurn() {
        func group(_ id: String, _ at: String) -> TransferDownloadGroup {
            let json = #"{"groupId":"\#(id)","createdAt":"\#(at)","expiresAt":"2030-01-01T00:00:00.000Z","files":[{"id":"f","fileName":"shot.png","contentType":null,"status":"ready"}]}"#
            return try! JSONDecoder().decode(TransferDownloadGroup.self, from: Data(json.utf8))
        }
        let stamp = ISO8601DateFormatter()
        let first = ChatMessage(id: "a1", role: .assistant, parts: [], createdAt: stamp.date(from: "2026-10-06T10:00:00Z"))
        let second = ChatMessage(id: "a2", role: .assistant, parts: [], createdAt: nil)
        let messages = [ChatMessage.user("hi"), first, ChatMessage.user("again"), second]
        let anchored = TransferDownloadGroup.anchor(
            [group("late", "2026-10-06T10:05:00.000Z"), group("early", "2026-10-06T09:59:00.000Z")], in: messages)
        #expect(anchored["a1"]?.map(\.groupId) == ["early"])
        #expect(anchored["a2"]?.map(\.groupId) == ["late"])
        #expect(anchored["a1"]?.first?.readyFiles.first?.isImage == true)
        #expect(TransferDownloadGroup.anchor([group("x", "2026-10-06T10:00:00.000Z")], in: [ChatMessage.user("only")]).isEmpty)

        // A group the reply cites shows where it is cited, not again as a card below the reply.
        let cited = "0123456789abcdef01234567"
        let citing = ChatMessage(id: "a3", role: .assistant,
                                 parts: [.text(.init(text: "![shot](https://nuphos.ai/_reply-images/\(cited))", state: .done))],
                                 createdAt: nil)
        #expect(TransferDownloadGroup.anchor([group(cited, "2026-10-06T10:00:00.000Z")], in: [citing]).isEmpty)
    }
}
