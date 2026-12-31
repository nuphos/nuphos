import Foundation
import Testing
@testable import nuphos_ios

enum EntityRefTests {
    @Test static func run() {
        readsEntityRefParts()
        readsChipLinks()
        findsLinkedObjectsOnce()
        aPostWithOnlyRefsIsAPost()
        decodesWhatResolveSays()
        linesSayKindAndState()
        onlyWhatCanOpenOpens()
        aLinkReportedTwiceOpensOnce()
        print("Entity refs passed")
    }

    private static func part(_ fields: [String: String]) -> JSONValue { .object(fields.mapValues(JSONValue.string)) }

    private static func readsEntityRefParts() {
        #expect(EntityRef(part: part(["type": "entity-ref", "kind": "todo", "id": "t1"])) == EntityRef(kind: .todo, id: "t1"))
        #expect(EntityRef(part: part(["type": "entity-ref", "kind": "board", "id": "b1"])) == nil)
        #expect(EntityRef(part: part(["type": "text", "kind": "todo", "id": "t1"])) == nil)
    }

    private static func readsChipLinks() {
        #expect(EntityRef(url: URL(string: "nuphos://decision/call_42")!) == EntityRef(kind: .decision, id: "call_42"))
        #expect(EntityRef(kind: .trigger, id: "abc").url.absoluteString == "nuphos://trigger/abc")
        // Not an object: a sign-in hand-off, another kind, a path, an id resolve refuses.
        for link in ["nuphos://open?url=x", "nuphos://board/b1", "nuphos://todo/a/b", "nuphos://todo/", "https://todo/t1"] {
            #expect(EntityRef(url: URL(string: link)!) == nil, "\(link)")
        }
    }

    private static func findsLinkedObjectsOnce() {
        let text = "Ship [notes](nuphos://todo/t1), ask [Ops](nuphos://thread/s-1) and [notes](nuphos://todo/t1). `[x](nuphos://board/b)`"
        #expect(EntityRef.linked(in: text) == [EntityRef(kind: .todo, id: "t1"), EntityRef(kind: .thread, id: "s-1")])
        #expect(EntityRef.linked(in: "no links").isEmpty)
    }

    private static func aPostWithOnlyRefsIsAPost() {
        var message = ChatMessage(id: "m1", role: .user, parts: [
            ChatPart(json: part(["type": "entity-ref", "kind": "trigger", "id": "tr1"])),
            ChatPart(json: part(["type": "entity-ref", "kind": "decision", "id": "d1"])),
        ], createdAt: nil)
        message.metadata = .object([
            "version": .number(1), "sentAt": .string("2026-11-03T09:00:00.000Z"),
            "sender": .object(["type": .string("agent"), "id": .string("agent-1"), "displayName": .string("Ops")]),
        ])
        let post = ChannelPost(message)
        #expect(post?.refs == [EntityRef(kind: .trigger, id: "tr1"), EntityRef(kind: .decision, id: "d1")])
        #expect(post?.text == "")
    }

    private static func decodesWhatResolveSays() {
        let data = Data("""
        [{"kind":"thread","id":"s1","accessible":true,"title":"Ops","status":"running","bot":true,"target":{"sessionId":"s1"}},
         {"kind":"todo","id":"t9","accessible":false}]
        """.utf8)
        let read = try! JSONDecoder().decode([ResolvedEntity].self, from: data)
        #expect(read[0].title == "Ops" && read[0].bot == true && read[0].target?.sessionId == "s1")
        #expect(read[1] == .unavailable(EntityRef(kind: .todo, id: "t9")))
    }

    private static func linesSayKindAndState() {
        let now = ISO8601DateFormatter().date(from: "2026-11-03T09:00:00Z")!
        func line(_ kind: EntityRef.Kind, _ status: String, edit: (inout ResolvedEntity) -> Void = { _ in }) -> ResolvedEntity.Line {
            var entity = ResolvedEntity(kind: kind, id: "x", accessible: true, title: "X", status: status)
            edit(&entity)
            return entity.line(now: now)
        }
        #expect(line(.todo, "open") == .init(kind: "Todo"))
        let overdue = line(.todo, "open") { $0.dueAt = "2026-11-01T09:00:00.000Z" }
        #expect(overdue.tone == .attention && overdue.state?.hasPrefix("Overdue · ") == true)
        #expect(line(.todo, "done").tone == .success)
        #expect(line(.trigger, "paused") { $0.scheduleLabel = "Every day at 9:00" } == .init(kind: "Schedule", state: "Every day at 9:00 · Paused", tone: .warning))
        #expect(line(.trigger, "ended") == .init(kind: "Schedule", state: "Ended"))
        #expect(line(.decision, "pending") == .init(kind: "Inbox", state: "Needs your reply", tone: .attention))
        #expect(line(.decision, "withdrawn") == .init(kind: "Inbox", state: "Withdrawn", struck: true))
        #expect(line(.thread, "running") { $0.bot = true } == .init(kind: "Bot", state: "Running", tone: .success))
        #expect(line(.thread, "idle") { $0.bot = true } == .init(kind: "Bot"))
        #expect(line(.thread, "idle") == .init(kind: "Task", state: "Done"))
    }

    private static func onlyWhatCanOpenOpens() {
        var trigger = ResolvedEntity(kind: .trigger, id: "tr", accessible: true)
        #expect(!trigger.opens)
        trigger.target = .init(sessionId: "bot")
        #expect(trigger.opens)
        #expect(ResolvedEntity(kind: .todo, id: "t", accessible: true).opens)
        #expect(!ResolvedEntity.unavailable(EntityRef(kind: .thread, id: "s")).opens)
    }

    private static func aLinkReportedTwiceOpensOnce() {
        let ref = EntityRef(kind: .trigger, id: "tr1")
        var opening: OpeningEntity?
        opening.follow(ref)
        #expect(opening == .link(ref))
        opening = .read(.unavailable(ref))
        opening.follow(ref)
        #expect(opening == .read(.unavailable(ref)))
        // Closed: the same link opens again.
        opening = nil
        opening.follow(ref)
        #expect(opening == .link(ref))
    }
}
