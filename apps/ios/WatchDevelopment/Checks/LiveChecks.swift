import Foundation
import CryptoKit

// Registered solely on the in-memory test URLSession. All request data is synthetic.
final class Fixture: URLProtocol {
    static let channel = UUID().uuidString.lowercased()
    static let own = "fixture.person"
    static let team = "fixture.team"
    static let bot = UUID().uuidString.lowercased()
    static var inbox: [[String: Any]] = []
    static var inboxOwner = true
    static var cardReplies = [[String]]()
    static var answerStatus = 200
    static var answers = [[String]]()
    static var pagination = 0
    static let marker = "test-only"
    static var sent: [String: String] = [:]
    static var delivered = 0
    static var writes = 0
    static var denied = false
    static var consent = true
    static var consentOffline = false
    static var archived = false
    static var group = false
    static var badReceipt = false
    static var readonly = false
    static var replyBody = false
    static var forbidden = false
    static var calls = 0
    static var groupMode = false
    static var groupTitle = "設計交流"
    static var member = true
    static var scopes: [String] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        precondition(url.host == "wrist.invalid" && url.scheme == "https")
        Fixture.calls += 1
        let path = url.path
        let method = request.httpMethod!
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let auth = request.value(forHTTPHeaderField: "Authorization")
        precondition(auth == "Bearer " + Fixture.marker)
        if path.hasPrefix("/agent") {
            precondition(query.contains { $0.name == "teamId" && $0.value == Fixture.team })
        }
        func rawBody() -> Data {
            var data = request.httpBody ?? Data()
            if data.isEmpty, let stream = request.httpBodyStream {
                stream.open()
                defer { stream.close() }
                var block = [UInt8](repeating: 0, count: 512)
                while stream.hasBytesAvailable {
                    let count = stream.read(&block, maxLength: block.count)
                    if count <= 0 { break }
                    data.append(contentsOf: block[0..<count])
                }
            }
            return data
        }
        func body() -> [String: String] {
            try! JSONDecoder().decode([String:String].self, from: rawBody())
        }
        func finish(_ object: Any, _ code: Int = 200) {
            let response = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: nil)!
            client!.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client!.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: object))
            client!.urlProtocolDidFinishLoading(self)
        }
        var row: [String: Any] = ["sessionId": Fixture.channel, "userId": Fixture.own,
            "teamId": Fixture.team, "kind":"channel", "isOwner":true, "readOnly":Fixture.readonly,
            "faces":[["id":Fixture.bot, "name":"測試", "agent":["avatar":"01-vermeer-girl", "avatarBackground":"mint"]]],
            "agentSessionIds":[Fixture.bot], "participantIds": [Fixture.own],
            "group":Fixture.group, "activitySource":["linkedSlackThread":false]]
        if Fixture.groupMode {
            row["title"] = Fixture.groupTitle
            row["group"] = true
            row["activitySource"] = ["linkedSlackThread":false, "origin":"unknown"]
            row["userId"] = "another.owner"
            row["isOwner"] = false
            row["participantIds"] = Fixture.member ? [Fixture.own] : []
        }
        func post(_ id: String, _ mine: Bool, _ text: String) -> [String: Any] {
            ["id":id,"metadata":["version":1, "sender":["type":mine ? "user":"agent", "displayName":"測試夥伴", "id":mine ? Fixture.own:Fixture.bot]],
             "parts":[["type":"text","text":text],["type":"tool","text":"NO ACTION"]]]
        }
        let selected = "/agent/conversations/" + Fixture.channel
        if Fixture.denied { finish([:],401); return }
        if Fixture.forbidden { finish([:],403); return }
        switch (method, path) {
        case ("GET","/auth/ai-consent"):
            if Fixture.consentOffline {
                client!.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
                return
            }
            finish(["accepted":Fixture.consent,"version":"2026-11-23"])
        case ("POST", "/agent/conversations/" + Fixture.bot + "/decisions/nuphos-second/answer"):
            let json = try! JSONDecoder().decode([String:[String]].self, from: rawBody())
            precondition(Set(json.keys) == ["choices"])
            Fixture.cardReplies.append(json["choices"]!)
            finish(["ok":true])
        case ("POST", "/agent/conversations/" + Fixture.bot + "/decisions/nuphos-ask/answer"):
            let json = try! JSONDecoder().decode([String:[String]].self, from: rawBody())
            precondition(Set(json.keys) == ["choices"])
            Fixture.answers.append(json["choices"]!)
            finish(["ok":Fixture.answerStatus == 200], Fixture.answerStatus)
        case ("GET","/agent/conversations") where query.contains(URLQueryItem(name:"pendingDecision",value:"true")):
            precondition(query.contains(URLQueryItem(name:"scope",value:"mine")))
            precondition(!query.contains { $0.name == "kind" })
            let foreign: [String:Any] = ["sessionId":UUID().uuidString, "isOwner":true, "parentSessionId": Fixture.bot,
                                          "inputRequests":[["question":"FOREIGN"]]]
            if !query.contains(URLQueryItem(name:"cursor",value:"next")) {
                Fixture.pagination += 1
                finish(["conversations":[foreign], "hasMore":true, "nextCursor":"next"])
            } else {
                let owned: [String:Any] = ["sessionId":Fixture.bot, "userId": Fixture.own, "isOwner":Fixture.inboxOwner,
                    "avatar":"01-vermeer-girl", "teamId":Fixture.team, "readOnly":false, "inputRequests":Fixture.inbox]
                finish(["conversations":[foreign,owned],"hasMore":false])
            }
        case ("GET","/agent/conversations"):
            precondition(query.contains { $0.name == "kind" && $0.value == "channel" })
            if Fixture.groupMode {
                let scope = query.first { $0.name == "scope" }!.value!
                precondition(scope == "mine" || scope == "shared")
                Fixture.scopes.append(scope)
                var rejected = [[String:Any]]()
                for delta: [String:Any] in [
                    ["teamId":"other"], ["group":false], ["archivedAt":"today"], ["title":""],
                    ["activitySource":["linkedSlackThread":true,"origin":"nuphos"]],
                    ["external":["kind":"slack"]], ["participantIds":[]],
                    ["activitySource":["linkedSlackThread":false,"origin":"slack"]]
                ] {
                    var other = row.merging(delta) { _, v in v }
                    other["sessionId"] = UUID().uuidString
                    rejected.append(other)
                }
                if scope == "shared" { rejected.append(row) }
                finish(["conversations":rejected,"hasMore":false])
                return
            }
            precondition(query.contains { $0.name == "scope" && $0.value == "mine" })
            var other = row
            other["participantIds"] = ["not-the-viewer"]
            var linked = row
            linked["activitySource"] = ["linkedSlackThread":true]
            finish(["conversations":[row,other,linked],"hasMore":false])
        case ("GET",selected):
            var value = row
            if Fixture.archived { value["archivedAt"] = "today" }
            var list = [post("first",true,"第一則"),post("second",false,"回覆")]
            if let id = Fixture.sent["id"] {
                list.append(post(id,true,Fixture.sent["text"]!))
                if Fixture.replyBody { list.append(post("third",false,"新回覆")) }
            }
            if Fixture.groupMode {
                let actor: [String: Any] = ["version":1, "sender":["type":"user", "id":"not-the-viewer","displayName":"小林"]]
                list.append(["id":"peer", "metadata":actor, "parts":[["type":"text","text":"一起看"]]])
                for (key, value) in ["requestId":"question", "answeredIn":"inbox", "answeredCard":["body":"hidden"]] as [String:Any] {
                    var marked = actor
                    marked[key] = value
                    list.append(["id":"marked-" + key, "metadata":marked, "parts":[["type":"text","text":"PRIVATE"]]])
                }
                list.append(["id":"file", "metadata":actor, "parts":[["type":"file","text":"PRIVATE"]]])
                list.append(["id":"question", "metadata":actor, "parts":[["type":"text","text":"PRIVATE"],["type":"entity-ref","kind":"decision"]]])
                list.append(["id":"system", "metadata":["version":1,"sender":["type":"system","id":"sys"]], "parts":[["type":"text","text":"PRIVATE"]]])
            }
            if query.contains(where: { $0.name == "messages" && $0.value == "omit" }) { list = [] }
            value["messages"] = list
            finish(value)
        case ("POST", selected + "/channel-messages"):
            let fields = body()
            precondition(Set(fields.keys) == ["id","text"] && fields["text"] == "第二次提問")
            Fixture.writes += 1
            if fields["id"] != Fixture.sent["id"] { Fixture.delivered += 1 }
            Fixture.sent = fields
            finish(["id":Fixture.badReceipt ? "wrong" : fields["id"]!],201)
        default: fatalError("Unexpected route")
        }
    }
}

@main
enum LiveChecks {
    @MainActor static func main() async throws {
        let owner = Fixture.own
        let tenant = WatchScope(team: Fixture.team, account: owner, base: URL(string: "https://wrist.invalid")!)
        precondition(!tenant.allows("wrong"))
        let custom = URL(string: "https://self.invalid:8443/prefix")!
        precondition(WatchScope.server(signedIn: custom, active: custom, preview: nil) == custom)
        precondition(WatchScope.server(signedIn: custom, active: tenant.base, preview: nil) == nil)
        precondition(WatchScope.server(signedIn: custom, active: custom, preview: tenant.base) == nil)
        precondition(WatchScope.server(signedIn: tenant.base, active: tenant.base, preview: tenant.base) == tenant.base)
        for url in ["http://self.invalid", "https://name@self.invalid", "https://self.invalid/?query", "https://self.invalid/#fragment"] {
            let unsafe = URL(string: url)!
            precondition(WatchScope.server(signedIn: unsafe, active: unsafe, preview: nil) == nil)
        }
        print("PASS self-hosted HTTPS port and path, changed origin, isolated preview and unsafe server rejection")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Fixture.self]
        let api = WatchConversationClient(tenant: tenant, bearer: Fixture.marker, consentVersion: "2026-11-23", configuration: configuration)
        let (choices, cursor) = try await api.choices(account: owner, cursor:nil)
        precondition(choices.count == 1 && cursor == nil)
        let s = choices[0], id = s.selection
        func wire(_ action: LiveQuery.Action) async throws -> LiveReply.Value {
            let data = try JSONEncoder().encode(LiveQuery(action))
            precondition((try? JSONDecoder().decode(LiveQuery.self, from: Data(#"{"bot":"old","message":"example"}"#.utf8))) == nil)
            let req = try JSONDecoder().decode(LiveQuery.self, from: data)
            let value = try await DirectService.handle(req, api: api) { s }
            let response = LiveReply(nonce:req.nonce,result:value).encoded()
            let raw = String(decoding: response, as: UTF8.self)
            for field in [Fixture.team,Fixture.channel,Fixture.own,Fixture.bot,Fixture.marker,"NO ACTION","FOREIGN","SENSITIVE","nuphos-ask"] {
                precondition(!raw.contains(field))
            }
            let decoded = try JSONDecoder().decode(LiveReply.self, from:response)
            precondition(decoded.nonce == req.nonce && response.count < 48000)
            return decoded.result
        }
        guard case .target(let t) = try await wire(.status), t == s.target,
              case .history(let first,true) = try await wire(.read(selection:id,before:nil,known:nil)),
              first.items.map(\.text) == ["第一則","回覆"] else { fatalError("selection / history") }
        guard case .unchanged(true) = try await wire(.read(selection:id,before:nil,known:"second"))
        else { fatalError("probe") }
        print("PASS account and team scope, private conversation filtering, text-only watch projection")
        let draft = UUID()
        let send = LiveQuery.Action.send(selection:id,draft:draft,text:"第二次提問",confirmed:true)
        func rejected(_ action: LiveQuery.Action) async {
            do { _ = try await wire(action); fatalError("should not reach a send") } catch {}
        }
        let ask: [String:Any] = ["category":"preference", "question":"選擇配色", "body":"請參考完整內容",
            "options":["綠","藍","紅"],"id":"nuphos-ask","status":"open","askedAt":"2026-02-01T00:00:00Z",
            "channelId": Fixture.channel]
        func variant(_ delta: [String: Any]) -> [String: Any] {
            ask.merging(delta) { _, value in value }
        }
        let multi = variant(["multiSelect":true])
        let read: LiveQuery.Action = .questions(selection:id)
        func answer(_ card: WristChoice,_ picked:[Int],_ confirmed:Bool = true) -> LiveQuery.Action {
            .answer(selection:id,card:card.id,indices:picked,confirmed:confirmed)
        }
        func batch() async throws -> ChoiceBatch {
            guard case .questions(let value) = try await wire(read) else { fatalError("wrong response") }
            return value
        }
        let pairA = variant(["question":"剛才在手錶上，哪些操作用起來順手？",
                             "body":"可選多項。這次只記錄體驗，不會更改設定。",
                             "options":["點頭像進對話","轉錶冠看前文","語音或手寫輸入","核對訊息並送出","還要再試試"],
                             "multiSelect":true,"askedAt":"2026-12-13T16:20:39.900Z"])
        let pairB = variant(["question":"剛才那句「手錶回傳成功」在哪裡看到了？",
                             "body":"請選最符合的一項，只用來核對回覆有沒有到手錶。",
                             "options":["手錶直接看到","重開對話後在手錶看到","只在手機看到","兩邊都沒看到","還沒核對"],
                             "id":"nuphos-second","askedAt":"2026-12-13T16:20:42.004Z"])
        Fixture.inbox = [pairB,pairA]
        let pair = try await batch()
        precondition(pair.cards.count == 2 && !pair.onPhone)
        precondition(pair.cards.map(\.multiple) == [true,false])
        precondition(pair.cards.map(\.options.count) == [5,5])
        let idA = pair.cards[0].id
        let b = pair.cards[1]
        guard case .answered(let accepted) = try await wire(answer(b,[0])), accepted == b.id else { fatalError("second card") }
        precondition(Fixture.cardReplies == [["手錶直接看到"]])
        Fixture.inbox = [pairA]
        let remaining = try await batch()
        precondition(remaining.first?.id == idA && remaining.count == 1)
        await rejected(answer(b,[1]))
        precondition(Fixture.cardReplies.count == 1)
        Fixture.inbox = (1...20).map { variant(["id":"nuphos-large-\($0)", "body":String(repeating:"字",count:1500)]) }
        let many = try await batch()
        precondition(many.count == 20 && !many.cards.isEmpty && many.cards.count <= 10)
        Fixture.pagination = 0
        print("PASS posted pair: both 5-option questions visible, answer second first, retain first binding, reject closed, bounded transfer")
        Fixture.inbox = [ask, variant(["id":"sensitive","category":"approval","body":"SENSITIVE"])]
        let initial = try await batch()
        let single = initial.first!
        precondition(initial.onPhone && initial.count == 1 && !single.multiple && Fixture.pagination == 1)
        precondition(single.toggling(1, in: [2]) == [1] && single.toggling(1, in: [1]).isEmpty)
        for bad in [[],[0,1],[4],[-1],[2,2]] { await rejected(answer(single,bad)) }
        await rejected(answer(single,[1],false))
        Fixture.inboxOwner = false
        await rejected(read)
        await rejected(answer(single,[1]))
        Fixture.inboxOwner = true
        Fixture.group = true
        await rejected(read)
        Fixture.group = false
        Fixture.readonly = true
        await rejected(answer(single,[0]))
        Fixture.readonly = false
        for delta: [String: Any] in [
            ["category":"approval"],["category":"integration"],["category":"risk_tradeoff"],
            ["category":"credential"],["category":"computer"],["body":"請輸入密碼"],["body":"https://example.com"],
            ["question":"請確認授權"],["options":["a","a"]],["options":["a","登入"]],["secretName":"SENSITIVE"],
            ["files":["f"]],["fields":[]],["planId":"p"],["providers":["p"]],["questions":[["question":"q"]]],
            ["about":["f"]],["status":"answered"],["snoozedUntil":"2999-12-31T00:00:00Z"],
            ["expiresAt":"2020-01-01T00:00:00Z"],["channelId":UUID().uuidString],["newCapability":"SENSITIVE"]
        ] {
            Fixture.inbox = [variant(delta)]
            let result = try await batch()
            precondition(result.first == nil)
            await rejected(answer(single,[1]))
        }
        for edit in [variant(["options":["藍","綠","紅"]]),variant(["body":"已修改"]), variant(["question":"新版"]),
                     variant(["updatedAt":"2026-05-02T00:00:00Z"]), multi] {
            Fixture.inbox = [edit]
            await rejected(answer(single,[0]))
        }
        Fixture.inbox = []
        await rejected(answer(single,[0]))
        Fixture.inbox = [multi]
        let q = try await batch().first!
        precondition(q.multiple && q.id != single.id && q.toggling(0, in: [1]) == [0,1])
        precondition(q.toggling(1, in: [1,2]) == [2] && q.picks([2,0]) == ["綠","紅"])
        await rejected(answer(q,[2,2]))
        await rejected(.answer(selection:UUID(),card:q.id,indices:[1],confirmed:true))
        Fixture.consent = false
        await rejected(answer(q,[2]))
        Fixture.consent = true
        var selectedCount = 0
        do {
            _ = try await DirectService.handle(LiveQuery(answer(q,[0])), api:api) {
                selectedCount += 1
                return selectedCount < 6 ? s : nil
            }
            fatalError("selection changed")
        } catch {}
        precondition(Fixture.answers.isEmpty)
        guard case .answered(let tag) = try await wire(answer(q,[2,0])), tag == q.id else { fatalError("multi") }
        Fixture.inbox = [ask]
        guard case .answered = try await wire(answer(single,[1])) else { fatalError("single") }
        precondition(Fixture.answers == [["綠","紅"],["藍"]] && Fixture.writes == 0)
        for (status,expected) in [(409,LiveProblem.outdated),(503,.uncertain)] {
            Fixture.answerStatus = status
            let calls = Fixture.answers.count
            do { _ = try await wire(answer(single,[2])); fatalError("false success") }
            catch let e as LiveProblem { precondition(e == expected) }
            precondition(Fixture.answers.count == calls + 1)
        }
        print("PASS paged inbox, one Bot, sensitive/compound filters, stale choices, consent, single/multi, exact choices POST, conflict and uncertain delivery without retries")
        await rejected(.send(selection:id,draft:draft,text:"第二次提問",confirmed:false))
        await rejected(.send(selection:UUID(),draft:draft,text:"第二次提問",confirmed:true))
        Fixture.group = true; await rejected(send); Fixture.group = false
        Fixture.readonly = true; await rejected(send); Fixture.readonly = false
        Fixture.denied = true; await rejected(send); Fixture.denied = false
        Fixture.forbidden = true; await rejected(send); Fixture.forbidden = false
        Fixture.archived = true; await rejected(send); Fixture.archived = false
        Fixture.consent = false; await rejected(send); Fixture.consent = true
        for invalidateAt in [2,3] {
            var count = 0
            do {
                _ = try await DirectService.handle(LiveQuery(send), api: api) {
                    count += 1
                    return count < invalidateAt ? s : nil
                }
                fatalError("delivered after selection changed")
            } catch LiveProblem.changed {}
        }
        precondition(Fixture.writes == 0)
        Fixture.badReceipt = true; await rejected(send); Fixture.badReceipt = false
        guard case .accepted(let receipt) = try await wire(send), receipt == draft else { fatalError("receipt") }
        precondition(Fixture.writes == 2 && Fixture.delivered == 1)
        Fixture.replyBody = true
        guard case .history(let new, true) = try await wire(.read(selection:id,before:nil,known:"second")),
              new.items.last?.text == "新回覆" else { fatalError("incoming") }
        let replacement = try await api.choices(account: owner, cursor:nil).0[0]
        let menu = CompanionMenu()
        guard case let .menu(options, continuation) = try await menu.page(nil, fetch: { _ in (choices, "private-page") }, valid: { true }),
              let handle = options.first?.id, let continuation, menu.router == nil else { fatalError("directory") }
        let packed = LiveReply(nonce: UUID(), result: .menu(options, more: continuation)).encoded()
        guard case .menu(let decoded, _) = try JSONDecoder().decode(LiveReply.self, from: packed).result,
              decoded.first?.avatar == "01-vermeer-girl" else { fatalError("directory lost the avatar") }
        let displayed = String(decoding: packed, as: UTF8.self)
        for hidden in [Fixture.own,Fixture.channel,Fixture.team,Fixture.bot,"private-page","第二次提問","avatarBackground","backgroundRGB","mint"] {
            precondition(!displayed.contains(hidden))
        }
        let more = try await menu.page(continuation, fetch: { cursor in
            precondition(cursor == "private-page")
            return ([replacement],nil)
        }, valid: { true })
        guard case .menu([],nil) = more else { fatalError("dedup") }
        let chosen = try await menu.open(handle, api: api, valid: {true})
        precondition(chosen.id != handle && menu.router?.destination.selection == chosen.id)
        _ = try await menu.page(nil,fetch:{_ in ([replacement],nil)},valid:{true})
        precondition(menu.router == nil)
        do { _ = try await menu.open(handle,api:api,valid:{true}); fatalError("stale list") } catch LiveProblem.changed {}
        do { _ = try await menu.open(replacement.selection,api:api,valid:{false}); fatalError("logout") } catch LiveProblem.changed {}
        print("PASS watch-only selection, private cursor, deduplication, distinct handles and invalidation")
        let router = CompanionRouter(api: api, destination: s)
        let writesBefore = Fixture.writes
        let draftID = UUID()
        let intent = LiveQuery(.send(selection: id, draft: draftID, text: "第二次提問", confirmed: true))
        guard case .failure(.changed) = await router.route(intent, current: { nil }) else { fatalError("logout") }

        guard case .failure(.changed) = await router.route(intent, current: { replacement }) else { fatalError("reselected") }
        precondition(Fixture.writes == writesBefore)
        Fixture.consentOffline = true
        guard case .failure(.delivery) = await router.route(intent, current: { s }) else { fatalError("preflight") }
        precondition(Fixture.writes == writesBefore)
        Fixture.consentOffline = false
        let deliveredBefore = Fixture.delivered
        Fixture.badReceipt = true
        guard case .failure(.delivery) = await router.route(intent, current: { s }) else { fatalError("lost receipt") }
        Fixture.badReceipt = false
        let changed = LiveQuery(.send(selection: id, draft: draftID, text: "改寫", confirmed: true))
        guard case .failure(.delivery) = await router.route(changed, current: { s }) else { fatalError("different draft") }
        precondition(Fixture.writes == writesBefore + 1)
        Fixture.readonly = true
        guard case .failure(.readOnly) = await router.route(intent, current: { s }) else { fatalError("retry skipped access check") }
        Fixture.readonly = false
        for _ in 1...2 {
            guard case .accepted(let receipt) = await router.route(intent, current: { s }), receipt == draftID
            else { fatalError("retry and replay") }
        }
        guard case .failure(.delivery) = await router.route(changed, current: { s }) else { fatalError("wrong receipt") }
        precondition(Fixture.writes == writesBefore + 2 && Fixture.delivered == deliveredBefore + 1)
        print("PASS failed preflight, lost receipt, access recheck, same-ID retry, one stored message, changed payload refused")
        Fixture.answerStatus = 503
        let previous = Fixture.answers.count
        let attempt = LiveQuery(answer(single, [2]))
        guard case .failure(.uncertain) = await router.route(attempt, current: { s }) else { fatalError("unknown result") }
        precondition(Fixture.answers.count == previous + 1)
        Fixture.answerStatus = 409
        guard case .failure(.outdated) = await router.route(attempt, current: { s }) else { fatalError("conflict after retry") }
        precondition(Fixture.answers.count == previous + 2)
        Fixture.answerStatus = 200
        let freshRouter = CompanionRouter(api: api, destination: s)
        for _ in 1...2 {
            guard case .answered(let key) = await freshRouter.route(attempt, current: { s }), key == single.id
            else { fatalError("answer and replay") }
        }
        guard case .failure(.outdated) = await freshRouter.route(LiveQuery(answer(single, [0])), current: { s })
        else { fatalError("different picks") }
        precondition(Fixture.answers.count == previous + 3)
        print("PASS logout, changed target, uncertain answer revalidated, exact answer replay, changed choices refused")
        print("PASS explicit send, permission, consent, confirmed replies, no second login")
        let huge = String(repeating:"雨\n🍵",count:12000)
        let pieces = WristPost(id:"one",mine:false,text:huge).fragments()
        var page = try LivePage.pack(pieces,before:nil,truncated:false)
        while page.more {
            let first = page.items.first!.id
            let prev = try LivePage.pack(pieces,before:first,truncated:false)
            let encoded = LiveReply(nonce:UUID(),result:.history(prev,writable:true)).encoded()
            precondition(encoded.count < 48000)
            page.apply(prev,before:first)
        }
        precondition(page.items.map(\.text).joined() == huge)
        print("PASS Unicode transcript reassembly and packet bounds. All HTTP exchanges intercepted in memory.")
        try await verifyGroup(api, replacement)
    }

    @MainActor static func verifyGroup(_ api: WatchConversationClient, _ bot: DirectSelection) async throws {
        Fixture.groupMode = true
        Fixture.sent = [:]
        let previous = Fixture.calls
        do {
            _ = try await api.groups(account: Fixture.own, cursor: nil, policy: .off) { true }
            fatalError("disabled")
        } catch LiveProblem.denied {}
        precondition(previous == Fixture.calls)
        let menu = CompanionMenu()
        let (groups, next) = try await api.groups(account: Fixture.own, cursor: nil, policy: .send) { true }
        precondition(groups.count == 1 && next == nil && Fixture.scopes == ["mine","shared"])
        guard case let .menu(list, more) = try await menu.page(nil, section:.groups, fetch: { _ in (groups + [bot], "next") }, valid: {true}),
              let choice = list.first, list.count == 1, choice.isGroup, choice.name == Fixture.groupTitle,
              let more else { fatalError("wrong menu") }
        do {
            _ = try await menu.page(more, section:.bots, fetch: { _ in fatalError() }, valid:{true})
            fatalError("cursor leak")
        } catch LiveProblem.changed {}
        let item = try await menu.open(choice.id, api:api, valid:{true})
        let router = menu.router!
        let current = { menu.router?.destination }
        guard case .history(let page, true) = await router.route(.init(.read(selection:item.id, before:nil, known:nil)), current:current)
        else { fatalError("group transcript") }
        precondition(page.items.count == 3 && page.items[0].mine && page.items[1].senderName == "測試夥伴")
        precondition(page.items[2].senderName == "小林" && page.items[2].text == "一起看")
        let wire = String(decoding: try JSONEncoder().encode(page), as: UTF8.self)
        for key in ["not-the-viewer","PRIVATE", Fixture.own, Fixture.bot, Fixture.team, Fixture.channel] { precondition(!wire.contains(key)) }
        let start = Fixture.calls
        let writes = Fixture.writes
        let draft = UUID()
        func submit(_ confirmed: Bool = true, group: Bool = true) -> LiveQuery {
            .init(.send(selection:item.id,draft:draft,text:"第二次提問",confirmed:confirmed,group:group))
        }
        for forbidden: LiveQuery in [.init(.questions(selection:item.id)),
                 .init(.answer(selection:item.id, card:String(repeating:"a",count:64), indices:[0],confirmed:true)),
                 submit(false), submit(group:false)] {
            guard case .failure = await router.route(forbidden,current:current) else { fatalError("unsafe") }
        }
        precondition(Fixture.calls == start)
        Fixture.groupTitle = "改名"
        guard case .failure(.changed) = await router.route(submit(),current:current) else { fatalError("rename") }
        Fixture.groupTitle = "設計交流"
        Fixture.member = false
        guard case .failure(.changed) = await router.route(submit(),current:current) else { fatalError("leave") }
        Fixture.member = true
        Fixture.readonly = true
        guard case .failure(.readOnly) = await router.route(submit(),current:current) else { fatalError("read only") }
        Fixture.readonly = false
        precondition(Fixture.writes == writes)
        guard case .accepted = await router.route(submit(),current:current),
              case .accepted(let receipt) = await router.route(submit(),current:current), receipt == draft else { fatalError("send once") }
        _ = try await menu.page(nil,section:.bots,fetch:{ _ in ([bot],nil) },valid:{ true })
        guard case .failure(.changed) = await router.route(submit(),current:current) else { fatalError("stale draft") }
        precondition(Fixture.writes == writes + 1)
        let (read, _) = try await api.groups(account:Fixture.own, cursor:nil,policy:.read){true}
        _ = try await menu.page(nil, section:.groups,fetch:{ _ in (read,nil) },valid:{ true })
        let readOnly = try await menu.open(read[0].selection,api:api,valid:{true})
        precondition(!readOnly.writable && readOnly.isGroup)
        print("PASS group scope, mixed menu, byline, read-only, rename, removal, no questions or recorded answers, stale drafts and exactly one explicit send")
    }
}
