import Foundation
import Testing
@testable import nuphos_ios

struct RuntimeObservationTests {
    /// The line under a chat for each of its agents, as the chat's listing and this device know it (#8194).
    @Test static func aChatsAgentAtWork() throws {
        func agent(_ state: String?) throws -> ChannelAgent {
            let field = state.map { #","runtimeState":\#($0)"# } ?? ""
            return try JSONDecoder().decode(ChannelAgent.self, from: Data(#"{"sessionId":"bot","title":"Design Critic","ownerId":"them"\#(field)}"#.utf8))
        }
        func own(_ json: String) -> RuntimeObservation { RuntimeObservation(snapshot: JSONValue.parse(json)!, observedAt: 100) }
        let working = #"{"state":"active","schemaVersion":2,"phase":"working","channelIds":["chat-a"]}"#
        // Someone else's Bot: this device cannot read its runtime, so the listing says it.
        let listed = try agent(working)
        #expect(listed.working(in: "chat-a", own: nil))
        #expect(!listed.working(in: "chat-b", own: nil))
        #expect(try !agent(nil).working(in: "chat-a", own: nil))
        // The viewer's own reading wins either way: over a listing not read again yet, and with none.
        #expect(!listed.working(in: "chat-a", own: own(#"{"state":"idle","schemaVersion":2,"phase":"idle"}"#)))
        #expect(!listed.working(in: "chat-a", own: own(#"{"state":"active","schemaVersion":2,"phase":"working","channelIds":["chat-a"],"requests":[{"id":"q1","kind":"question"}]}"#)))
        #expect(try agent(nil).working(in: "chat-a", own: own(working)))
        // The turn starting or ending is a change of the chat's people, which is what redraws the line.
        #expect(try listed != agent(nil))
    }

    @Test static func run() throws {
        let oldUnread = ConversationUnread.forAccount("old-synthetic-token")
        oldUnread.receive(team: "shared", session: "same", activity: 9, read: 0, displayed: false)
        #expect(oldUnread.contains(team: "shared", session: "same"))
        #expect(!ConversationUnread.forAccount("new-synthetic-token").contains(team: "shared", session: "same"))
        #expect(RuntimeObservations.forAccount("old-synthetic-token") !== RuntimeObservations.forAccount("new-synthetic-token"))
        func snapshot(_ json: String, at time: Double) -> RuntimeObservation {
            RuntimeObservation(snapshot: JSONValue.parse(json)!, observedAt: time)
        }
        let working = snapshot(#"{"schemaVersion":2,"epoch":"a","revision":4,"state":"active","phase":"running_tools","label":"Running tools…","actions":{"send":false,"cancel":true,"steer":true,"reply":false}}"#, at: 100)
        #expect(working.executing && working.allows("steer"))
        #expect(!working.allows("send"))
        // A busy current runtime still takes a message into the session queue;
        // only one too old to report its state is not waited on.
        #expect(working.mayAcceptLater)
        #expect(snapshot(#"{"state":"disconnected"}"#, at: 100).mayAcceptLater)
        #expect(!snapshot(#"{"state":"active"}"#, at: 100).mayAcceptLater)
        // Time alone never turns a status into "Connection lost": returning
        // from the background showed that until the next read landed.
        #expect(working.status == "Running tools…")
        // A chat shows an agent typing only for a turn that answers that chat.
        let answering = snapshot(#"{"schemaVersion":2,"epoch":"a","revision":5,"state":"active","phase":"working","channelIds":["chat-a"]}"#, at: 100)
        #expect(answering.typing(in: "chat-a"))
        #expect(!answering.typing(in: "chat-b"))
        #expect(!snapshot(#"{"schemaVersion":2,"epoch":"a","revision":5,"state":"active","phase":"working","channelIds":[]}"#, at: 100).typing(in: "chat-a"))
        // The chat's line says what the agent is doing in its own words (#5831, Desktop's `stepOf`).
        func tools(_ tools: String, phase: String = "running_tools", label: String = "Running tools…", requests: String = "[]") -> RuntimeObservation {
            snapshot(#"{"schemaVersion":2,"state":"active","phase":"\#(phase)","label":"\#(label)","channelIds":["chat-a"],"requests":\#(requests),"tools":\#(tools)}"#, at: 100)
        }
        let described = tools(#"[{"id":"t1","status":"completed","description":"Read the release notes"},{"id":"t2","status":"running","title":"mcp__notes__search","description":"Look up\n  the  launch checklist","terminal":{"status":"running","command":"grep -r launch"}}]"#)
        // The agent's words outrank the command and the tool's name, on one line.
        #expect(described.ownWords == "Look up the launch checklist")
        // A finished call does not describe live work; a running one that says nothing is no sentence.
        #expect(tools(#"[{"id":"t1","status":"completed","description":"Read the release notes"}]"#).ownWords == nil)
        #expect(tools(#"[{"id":"t1","status":"running","title":"mcp__notes__search"}]"#).ownWords == nil)
        #expect(tools(#"[{"id":"t1","status":"completed","terminal":{"status":"running","command":"make"}}]"#, phase: "plan", label: "Draft the plan").ownWords == nil)
        // With nothing running, the plan entry is the agent's own words; any other phase label is not.
        #expect(tools("[]", phase: "plan", label: "Draft the plan").ownWords == "Draft the plan")
        #expect(tools("[]").ownWords == nil)
        // The line keeps the last words through a step that describes none, and forgets them when it closes.
        let quiet = tools(#"[{"id":"t3","status":"running","title":"Bash"}]"#)
        #expect(RuntimeObservation.heldWords(previous: "", described, open: true) == "Look up the launch checklist")
        #expect(RuntimeObservation.heldWords(previous: "Look up the launch checklist", quiet, open: true) == "Look up the launch checklist")
        #expect(RuntimeObservation.heldWords(previous: "", quiet, open: true) == "")
        #expect(RuntimeObservation.heldWords(previous: "Look up the launch checklist", described, open: false) == "")
        #expect(RuntimeObservation.heldWords(previous: "Old words", nil, open: true) == "Old words")
        // A turn held on a question or a tool approval runs no step: its card answers it.
        #expect(tools("[]", requests: #"[{"id":"q1","kind":"question"}]"#).holdsRequest)
        #expect(!described.holdsRequest)
        // A Bot's row in the chats list shows the dots its chat shows, from the same observation.
        func botChat(_ id: String) -> AgentConversation {
            var chat = AgentConversation(sessionId: id, title: "", messageCount: 1, createdAt: .now, lastActiveAt: .now)
            chat.kind = "channel"
            chat.faces = [ChatFace(id: "bot", name: "Bot", avatarURL: nil, agent: .init(avatar: "05-rembrandt", provider: nil))]
            return chat
        }
        let listed = RuntimeObservations.forAccount("list-synthetic-token")
        #expect(!botChat("chat-a").botTyping(in: listed, team: "t"))
        listed.receive(answering.snapshot, team: "t", session: "bot", observedAt: 100)
        #expect(botChat("chat-a").botTyping(in: listed, team: "t"))
        #expect(!botChat("chat-a").botTyping(in: listed, team: "other"))
        #expect(!botChat("chat-b").botTyping(in: listed, team: "t")) // Its turn answers another chat.
        // Only a chat with more than one other member names who posted.
        var post = botChat("chat-a")
        post.lastMessage = .init(text: "Hello", from: "Bot")
        #expect(post.previewLine == "Hello")
        post.faces?.append(ChatFace(id: "ann", name: "Ann", avatarURL: nil, agent: nil))
        #expect(post.previewLine == "Bot: Hello")
        // A desktop opens where the runtime says it can, or already shows one; not otherwise.
        #expect(snapshot(#"{"schemaVersion":2,"state":"idle","canOpenDesktop":true}"#, at: 100).canOpenDesktop)
        #expect(snapshot(#"{"schemaVersion":2,"state":"idle","tools":[{"kind":"desktop"}]}"#, at: 100).canOpenDesktop)
        #expect(!snapshot(#"{"schemaVersion":2,"state":"idle","tools":[{"kind":"browser"}]}"#, at: 100).canOpenDesktop)
        #expect(!working.canOpenDesktop)
        // A backend that names no chats: no dots rather than false ones.
        #expect(!working.typing(in: "chat-a"))
        #expect(!snapshot(#"{"schemaVersion":2,"epoch":"a","revision":6,"state":"idle","phase":"idle","channelIds":["chat-a"]}"#, at: 100).typing(in: "chat-a"))
        let old = snapshot(#"{"epoch":"a","revision":3,"state":"idle"}"#, at: 105)
        #expect(!working.accepts(old)) // A late HTTP reply cannot clear newer streaming work.
        let replay = snapshot(#"{"epoch":"a","revision":4,"state":"active"}"#, at: 90)
        #expect(!working.accepts(replay)) // Buffered frames cannot refresh stale connectivity.
        let retiredEpoch = snapshot(#"{"epoch":"old","revision":999,"state":"active"}"#, at: 90)
        #expect(!working.accepts(retiredEpoch))
        let restart = snapshot(#"{"schemaVersion":2,"epoch":"b","revision":1,"state":"idle","phase":"idle","actions":{"send":true}}"#, at: 105)
        #expect(working.accepts(restart) && restart.status == nil)
        let background = snapshot(#"{"schemaVersion":2,"state":"idle","phase":"background_tools","label":"Background tools are still running","actions":{"send":true,"steer":false}}"#, at: 100)
        #expect(background.backgroundRunning && !background.turnActive && !background.executing)
        #expect(ConversationIndicator(working, unread: true) == .turn)
        #expect(ConversationIndicator(background, unread: true) == .background) // Still running beats unread.
        #expect(ConversationIndicator(background, unread: false) == .background)
        #expect(ConversationIndicator(nil, unread: true) == .unread && ConversationIndicator(nil, unread: false) == .none)
        for phase in ["idle", "failed", "cancelled"] {
            let finished = snapshot(#"{"schemaVersion":2,"state":"idle","phase":"\#(phase)","actions":{"send":true}}"#, at: 100)
            #expect(!finished.backgroundRunning && ConversationIndicator(finished, unread: true) == .unread)
        }
        let disconnected = snapshot(#"{"state":"disconnected"}"#, at: 100)
        #expect(ConversationIndicator(disconnected, unread: false) == .none)
        // The list's warning icon follows what the server said, not how long
        // ago it said it.
        #expect(disconnected.unavailable)
        #expect(snapshot(#"{"state":"unsupported"}"#, at: 100).unavailable)
        #expect(snapshot(#"{"state":"idle"}"#, at: 100).unavailable) // No schemaVersion 2: cannot report.
        #expect(!working.unavailable)
        #expect(!background.unavailable)
        let paused = snapshot(#"{"schemaVersion":2,"state":"active","phase":"resume_disconnected","label":"Automatic continuation paused: output connection lost","actions":{"send":false}}"#, at: 100)
        #expect(paused.paused && !paused.turnActive && !paused.backgroundRunning)
        #expect(ConversationIndicator(paused, unread: false) == .none)
        #expect(!paused.unavailable) // A paused continuation still reports a status.
        let continuing = snapshot(#"{"schemaVersion":2,"state":"active","phase":"resume_pending","actions":{"send":false}}"#, at: 100)
        #expect(ConversationIndicator(continuing, unread: true) == .turn)
        #expect(background.allows("send") && !background.allows("steer"))
        let legacy = snapshot(#"{"state":"active","actions":{"steer":true}}"#, at: 100)
        #expect(!legacy.allows("steer"))
        let store = RuntimeObservations()
        store.receive(working.snapshot, team: "t", session: "s", observedAt: 100)
        store.receive(old.snapshot, team: "t", session: "s", observedAt: 105)
        #expect(store.value(team: "t", session: "s")?.revision == 4)
        // A poll that re-reads the same document leaves the store untouched,
        // so views showing it do not redraw.
        store.receive(working.snapshot, team: "t", session: "s", observedAt: 110)
        #expect(store.value(team: "t", session: "s")?.observedAt == 100)
        #expect(store.value(team: "other", session: "s") == nil)
        let unread = ConversationUnread()
        unread.receive(team: "t", session: "legacy", activity: nil, read: nil, displayed: false)
        unread.receive(team: "t", session: "s", activity: 2, read: 1, displayed: false)
        #expect(unread.contains(team: "t", session: "s") && !unread.contains(team: "t", session: "legacy"))
        unread.receive(team: "t", session: "s", activity: 2, read: 2, displayed: false)
        #expect(!unread.contains(team: "t", session: "s")) // Read on another device.
        unread.receive(team: "t", session: "s", activity: 2, read: 1, displayed: false)
        #expect(!unread.contains(team: "t", session: "s")) // A stale reply cannot move the marker back.
        unread.receive(team: "t", session: "s", activity: 3, read: 2, displayed: false)
        #expect(unread.contains(team: "t", session: "s"))
        let reader = UUID()
        unread.setReading(true, reader: reader, team: "t", session: "s")
        #expect(!unread.contains(team: "t", session: "s"))
        #expect(unread.claimRead(team: "t", session: "s") == nil) // A list row is not a displayed turn.
        unread.receive(team: "t", session: "s", activity: 3, read: 2, displayed: true)
        #expect(unread.claimRead(team: "t", session: "s") == 3)
        #expect(unread.claimRead(team: "t", session: "s") == nil)
        unread.confirm(team: "t", session: "s", target: 3, nil)
        #expect(unread.claimRead(team: "t", session: "s") == 3) // A failed read is retried.
        unread.confirm(team: "t", session: "s", target: 3, .init(activity: 3, read: 3))
        #expect(unread.isReading(team: "t", session: "s") && !unread.isReading(team: "t", session: "other"))
        unread.setReading(false, reader: reader, team: "t", session: "s")
        #expect(!unread.isReading(team: "t", session: "s"))
        #expect(!unread.contains(team: "t", session: "s"))
        unread.receive(team: "t", session: "s", activity: 4, read: 3, displayed: true)
        #expect(unread.contains(team: "t", session: "s") && unread.claimRead(team: "t", session: "s") == nil)
        // HomeView keeps one reader per kind on its open selection: opening another
        // moves the reader, closing clears it without ids, and the kinds stay apart.
        let chat = UUID(), conversation = UUID()
        unread.setReading(true, reader: conversation, team: "t", session: "a")
        unread.setReading(true, reader: conversation, team: "t", session: "b")
        #expect(!unread.isReading(team: "t", session: "a") && unread.isReading(team: "t", session: "b"))
        unread.setReading(true, reader: chat, team: "t", session: "c")
        unread.setReading(false, reader: conversation, team: "", session: "")
        #expect(!unread.isReading(team: "t", session: "b") && unread.isReading(team: "t", session: "c"))
        unread.setReading(false, reader: chat, team: "", session: "")
        #expect(!unread.isReading(team: "t", session: "c"))
        // A chat opened at an older message is open, but stays unread until its newest post is on screen.
        unread.receive(team: "t", session: "d", activity: 3, read: 1, displayed: true)
        unread.setReading(true, reader: chat, team: "t", session: "d", caughtUp: false)
        #expect(unread.isReading(team: "t", session: "d") && unread.contains(team: "t", session: "d"))
        #expect(unread.claimRead(team: "t", session: "d") == nil)
        unread.setReading(true, reader: chat, team: "t", session: "d", caughtUp: true)
        #expect(!unread.contains(team: "t", session: "d") && unread.claimRead(team: "t", session: "d") == 3)
        // Closed while behind, the reader starts the next chat caught up.
        unread.setReading(true, reader: chat, team: "t", session: "d", caughtUp: false)
        unread.setReading(false, reader: chat, team: "", session: "")
        unread.receive(team: "t", session: "e", activity: 2, read: 1, displayed: true)
        unread.setReading(true, reader: chat, team: "t", session: "e")
        #expect(unread.claimRead(team: "t", session: "e") == 2)
        var messages = [ChatMessage.user("Start")]
        let index = RuntimeTranscript.autonomous("auto-one", messages: &messages)
        messages[index].parts.append(.text(.init(text: "Working", state: .streaming)))
        #expect(RuntimeTranscript.autonomous("auto-one", messages: &messages) == index)
        #expect(messages.count == 2 && messages[index].text == "Working")
        RuntimeTranscript.steering(id: "receipt", text: "Change direction", messages: &messages)
        RuntimeTranscript.steering(id: "receipt", text: "Change direction", messages: &messages)
        #expect(messages[index].parts.count == 2)
        // The stream receipt landing after the API acknowledgement names the sender.
        let sent = JSONValue.parse(#"{"version":1,"sender":{"type":"user","id":"u","displayName":"Ada"}}"#)
        RuntimeTranscript.steering(id: "receipt", text: "Change direction", metadata: sent, messages: &messages)
        #expect(messages[index].parts.count == 2)
        #expect(ChatRow.assistantRows(messages[index], live: true, lastApprovalCallId: nil).contains {
            if case .user(_, _, _, _, let sender, _) = $0 { return sender?.name == "Ada" }
            return false
        })
        var reducer = UIStreamReducer(message: messages[index])
        _ = reducer.apply(JSONValue.parse(#"{"type":"text-start","id":"after-steer"}"#)!)
        _ = reducer.apply(JSONValue.parse(#"{"type":"text-delta","id":"after-steer","delta":"Updated"}"#)!)
        messages[index] = reducer.message
        #expect(messages[index].parts.count == 3 && messages[index].text == "WorkingUpdated")
        let restored = try JSONDecoder().decode([ChatMessage].self, from: JSONEncoder().encode(messages))
        #expect(restored[index].parts[1] == messages[index].parts[1])
        #expect(restored[index].text == messages[index].text)
        messages = restored
        RuntimeTranscript.steering(id: "receipt", text: "Change direction", messages: &messages)
        #expect(messages[index].parts.count == 3)
        #expect(RuntimeTranscript.autonomous("auto-two", messages: &messages) == 2)
        RuntimeTranscript.steering(id: "receipt", text: "Change direction", messages: &messages)
        #expect(messages[2].parts.isEmpty) // Late receipt cannot migrate into the next turn.
        var server = messages[index]
        server.parts = [.text(.init(text: "WorkingUpdated", state: .done))]
        let merged = RuntimeTranscript.reconcile(server: server, local: messages[index])
        #expect(merged.parts.count == 3 && merged.text == "WorkingUpdated")
        server.parts = [.text(.init(text: "Working", state: .done))]
        #expect(RuntimeTranscript.reconcile(server: server, local: messages[index]).text == "WorkingUpdated")
        server.parts = []
        #expect(RuntimeTranscript.reconcile(server: server, local: messages[index]).text == "WorkingUpdated")
        server.parts = [.text(.init(text: "WorkingUpdated and finished", state: .done))]
        let advanced = RuntimeTranscript.reconcile(server: server, local: messages[index])
        #expect(advanced.text == "WorkingUpdated and finished" && advanced.parts.count == 2)
        let runningTool = ChatPart(json: JSONValue.parse(#"{"type":"tool-exec","toolCallId":"t","state":"input-available","input":{}}"#)!)
        let completedTool = ChatPart(json: JSONValue.parse(#"{"type":"tool-exec","toolCallId":"t","state":"output-available","output":"ok"}"#)!)
        var localToolMessage = messages[index]
        localToolMessage.parts.append(runningTool)
        server.parts = [.text(.init(text: localToolMessage.text, state: .done)), completedTool]
        let completed = RuntimeTranscript.reconcile(server: server, local: localToolMessage)
        #expect(!completed.parts.contains(runningTool) && completed.parts.filter { $0 == completedTool }.count == 1)
        let user = ChatMessage.user("Start this turn")
        var temporary = messages[index]
        temporary.id = "temporary-assistant"
        var canonical = server
        canonical.id = "canonical-assistant"
        let nextUser = ChatMessage.user("Another turn")
        let nextAssistant = ChatMessage(id: "next-assistant", role: .assistant, parts: [])
        let expanded = RuntimeTranscript.reconcile(
            server: [user, canonical, nextUser, nextAssistant], serverBase: 5,
            local: [user, temporary], localBase: 5
        )
        #expect(expanded.count == 4 && expanded[1].id == canonical.id)
        #expect(expanded[1].parts.contains(temporary.parts[1]))
        #expect(expanded[3].parts.isEmpty)
        let otherTurn = RuntimeTranscript.reconcile(server: [nextUser, canonical], serverBase: 5, local: [user, temporary], localBase: 5)
        #expect(!otherTurn[1].parts.contains(temporary.parts[1]))
        let planTurn = ChatMessage(id: "plan-turn", role: .assistant, parts: [.text(.init(text: "Plan #522 is ready", state: .done))])
        var approval = ChatMessage.user("Approved plan #522 — please proceed with plan #522.")
        approval.id = "approval"
        var sender = [user, planTurn, approval]
        RuntimeTranscript.userTurn([approval], messages: &sender)
        #expect(sender.map(\.id) == [user.id, "plan-turn", "approval"])
        var follower = [user, planTurn]
        RuntimeTranscript.userTurn([approval], messages: &follower)
        #expect(follower.map(\.id) == sender.map(\.id)) // The other device gains the message and the boundary.
        let partial = ChatMessage(id: "partial", role: .assistant, parts: [.text(.init(text: "I will", state: .streaming))])
        var lateJoiner = [user, planTurn, approval, partial]
        RuntimeTranscript.userTurn([approval], messages: &lateJoiner)
        #expect(lateJoiner.map(\.id) == sender.map(\.id)) // The replay rebuilds the stored partial answer.
        followingARunStartedElsewhereNeverEmptiesTheTranscript()
        print("Runtime observation, transcript replay, steering, turn start and unread regressions passed")
    }

    /// Another device starts a turn: this one moves to the new run, and the
    /// snapshot it moves with can arrive with nothing in it yet. Adopting it
    /// blindly blanks the screen until the replay refills it.
    static func followingARunStartedElsewhereNeverEmptiesTheTranscript() {
        var messages = [
            ChatMessage(id: "u1", role: .user, parts: [.text(.init(text: "deploy it", state: .done))]),
            ChatMessage(id: "a1", role: .assistant, parts: [.text(.init(text: "Done.", state: .done))]),
        ]
        var baseIndex = 0

        // The detail that comes with the new run has nothing to show yet.
        RuntimeTranscript.adopt(snapshot: [], firstIndex: nil, messages: &messages, baseIndex: &baseIndex)
        #expect(messages.count == 2, "an empty snapshot must not clear the transcript")

        // The replay then brings the remote turn in on top of what was there.
        let remote = ChatMessage(id: "u2", role: .user, parts: [.text(.init(text: "and roll back", state: .done))])
        RuntimeTranscript.userTurn([remote], messages: &messages)
        #expect(!messages.isEmpty, "the transcript is never empty between states")
        #expect(messages.map(\.id) == ["u1", "a1", "u2"], "got \(messages.map(\.id))")

        // A snapshot with content still replaces it, rebased.
        RuntimeTranscript.adopt(snapshot: [remote], firstIndex: 7, messages: &messages, baseIndex: &baseIndex)
        #expect(messages.map(\.id) == ["u2"] && baseIndex == 7)
    }
}
