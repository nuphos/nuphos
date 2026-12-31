import Foundation
import Testing
@testable import nuphos_ios

enum BotQuestionsTests {
    @Test static func run() {
        setupPreferencesStayInChat()
        listsTheBotsQuestionsAtAnyDepth()
        leavesOutOtherBotsAndTeammates()
        decodesTheOpenRequestsOfAListRow()
        decodesTheDesktopAComputerQuestionHandsOver()
        theInboxListsEveryOwnQuestionOnce()
        keepsTheBodyTheAgentWroteToDecideFrom()
        aPlanOrASecretIsNeverAnsweredInWords()
        aSecretRequestDrawsTheSecureInputCard()
        aFormRequestDrawsItsFieldsAndSite()
        aSecretSealedForAConnectorKeepsItOnItsCard()
        aCustomMcpSignInTakesNoAnswerOnThePhone()
        aQuestionNamingTheMembersOwnCredentialIsConnectable()
        everyOpenQuestionIsAnsweredOnItsCard()
        aMultiSelectOrSeveralQuestionsAreAForm()
        theInboxGroupsBySourceAndOpensTheNextQuestion()
        aBotsTaskQuestionIsInTheBotsGroup()
        snoozeOffersAnHourTomorrowAndNextMonday()
        aSnoozedQuestionLeavesTheInboxUntilItsTime()
        theInboxListsOneCardPerComputerScreen()
        aDismissalsReasonIsTrimmedAndCapped()
        askedAndSnoozedTimesReadWithOrWithoutFractions()
        print("Bot questions passed")
    }

    private static func askedAndSnoozedTimesReadWithOrWithoutFractions() {
        func question(_ asked: String?, _ snoozed: String?) -> BotQuestion {
            var request = AgentConversation.InputRequest(id: "t", category: "preference", question: "Q", options: nil, askedAt: asked)
            request.snoozedUntil = snoozed
            return BotQuestion(sessionId: "s", title: "s", request: request, runtime: nil, bot: nil)
        }
        let both = question("2026-12-11T07:00:00.250Z", "2026-12-11T08:00:00Z")
        #expect(both.askedDate == Date(timeIntervalSince1970: 1_796_972_400.25))
        #expect(both.snoozedDate == Date(timeIntervalSince1970: 1_796_976_000))
        let neither = question(nil, "not a time")
        #expect(neither.askedDate == nil)
        #expect(neither.snoozedDate == nil)
    }

    private static func setupPreferencesStayInChat() {
        var bot = row("setup")
        bot.botOnboarding = "active"
        bot.inputRequests = [.init(id: "purpose", category: "preference", question: "What should I own?", options: nil, askedAt: nil)]
        #expect(BotQuestions.open(rows: [bot]).isEmpty)
        #expect(BotQuestions.under(bot: "setup", rows: [bot]).count == 1)
        bot.botOnboarding = "completed"
        #expect(BotQuestions.open(rows: [bot]).count == 1)
    }

    private static func theInboxGroupsBySourceAndOpensTheNextQuestion() {
        func ask(_ session: String, _ id: String, _ at: String) -> BotQuestion {
            BotQuestion(sessionId: session, title: session, request: .init(id: id, category: "preference", question: id,
                                                                          options: nil, askedAt: at))
        }
        // Oldest first, as the listing gives them.
        let list = [ask("ops", "a", "2026-11-14T09:00:00Z"), ask("bot", "b", "2026-11-14T09:10:00Z"),
                    ask("ops", "c", "2026-11-14T09:20:00Z")]
        let groups = BotQuestions.grouped(list)
        // The source with the newest question first; its questions oldest first.
        #expect(groups.map { $0.map(\.request.id) } == [["a", "c"], ["b"]])
        #expect(BotQuestions.next(after: "ops:a", in: groups) == "ops:c")
        #expect(BotQuestions.next(after: "ops:c", in: groups) == "bot:b")
        // Past the end, back to the first; never the question itself.
        #expect(BotQuestions.next(after: "bot:b", in: groups) == "ops:a")
        #expect(BotQuestions.next(after: "ops:a", in: [[list[0]]]) == nil)
        #expect(list[0].askedDate != nil)
    }

    /// In local time: an hour from now, tomorrow at 9:00 and next Monday at 9:00, once on a Sunday,
    /// when the last two are the same time.
    private static func snoozeOffersAnHourTomorrowAndNextMonday() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Taipei")!
        func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
            calendar.date(from: DateComponents(year: 2026, month: 11, day: day, hour: hour, minute: minute))!
        }
        // Wednesday afternoon.
        let wednesday = Snooze.times(from: at(18, 14, 30), calendar: calendar)
        #expect(wednesday.map(\.label) == ["1 hour", "Tomorrow, 9:00", "Next Monday, 9:00"])
        #expect(wednesday.map(\.until) == [at(18, 15, 30), at(19, 9), at(23, 9)])
        // Sunday evening: tomorrow is next Monday, offered once.
        let sunday = Snooze.times(from: at(22, 20), calendar: calendar)
        #expect(sunday.map(\.until) == [at(22, 21), at(23, 9)])
        // Monday before 9:00: a week ahead, never today's 9:00.
        #expect(Snooze.times(from: at(23, 8), calendar: calendar).map(\.until) == [at(23, 9), at(24, 9), at(30, 9)])

        // Across a daylight-saving change, 9:00 stays 9:00 on the clock: New York falls back on 1 November.
        var newYork = Calendar(identifier: .gregorian)
        newYork.timeZone = TimeZone(identifier: "America/New_York")!
        func ny(_ month: Int, _ day: Int, _ hour: Int) -> Date {
            newYork.date(from: DateComponents(year: 2026, month: month, day: day, hour: hour))!
        }
        #expect(Snooze.times(from: ny(10, 31, 14), calendar: newYork).map(\.until)
            == [ny(10, 31, 15), ny(11, 1, 9), ny(11, 2, 9)])
    }

    /// A dismissal's reason is sent trimmed, never past what the server keeps, and not at all when empty.
    private static func aDismissalsReasonIsTrimmedAndCapped() {
        #expect(Snooze.reason("  Use the token in CI \n") == "Use the token in CI")
        #expect(Snooze.reason(" \n ") == nil)
        let long = String(repeating: "a", count: 1_200)
        #expect(Snooze.reason(long)?.count == 1_000)
    }

    /// A question snoozed until a time still to come leaves the Inbox and its count, and is listed
    /// as snoozed, soonest back first; once its time passes it is back.
    private static func aSnoozedQuestionLeavesTheInboxUntilItsTime() {
        func ask(_ id: String, until: String?) -> BotQuestion {
            let json = #"{"id":"\#(id)","category":"preference","question":"\#(id)?","options":["Yes"]"#
                + (until.map { #","snoozedUntil":"\#($0)""# } ?? "") + "}"
            return BotQuestion(sessionId: "s", title: "Agent", request: try! JSONDecoder().decode(
                AgentConversation.InputRequest.self, from: Data(json.utf8)))
        }
        let now = ISO8601DateFormatter().date(from: "2026-11-18T06:00:00Z")!
        let list = [ask("open", until: nil), ask("later", until: "2026-11-23T01:00:00.000Z"),
                    ask("past", until: "2026-11-18T05:00:00.000Z"), ask("soon", until: "2026-11-18T07:00:00Z")]
        #expect(list[1].snoozedDate == ISO8601DateFormatter().date(from: "2026-11-23T01:00:00Z"))
        #expect(BotQuestions.inbox(list, now: now).map(\.request.id) == ["open", "past"])
        #expect(BotQuestions.inbox(list, now: now, snoozed: true).map(\.request.id) == ["soon", "later"])
        // Its time passed: back in the Inbox.
        let later = now.addingTimeInterval(7 * 86_400)
        #expect(BotQuestions.inbox(list, now: later).count == 4)
        #expect(BotQuestions.inbox(list, now: later, snoozed: true).isEmpty)
    }

    private static func theInboxListsOneCardPerComputerScreen() {
        func ask(_ id: String, _ minute: Int, device: String = "mac", display: Int = 0, until: String? = nil) -> AgentConversation.InputRequest {
            var request = AgentConversation.InputRequest(
                id: id, category: "computer", question: id, options: ["I'm done", "Skip"], askedAt: "2026-11-09T03:0\(minute):00Z")
            request.desktop = .init(deviceId: device, display: display, title: "Mac")
            request.snoozedUntil = until
            return request
        }
        func task(_ id: String, _ request: AgentConversation.InputRequest, owner: Bool = true) -> AgentConversation {
            var task = row(id, owner: owner)
            task.inputRequests = [request]
            return task
        }
        let now = ISO8601DateFormatter().date(from: "2026-11-09T04:00:00Z")!
        func ids(_ list: [BotQuestion], answered: Set<String> = [], snoozed: Bool = false) -> [String] {
            BotQuestions.inbox(list, answered: answered, now: now, snoozed: snoozed).map(\.request.id)
        }
        let others = [
            task("calendar", ask("newer", 2)),
            task("display", ask("other-display", 3, display: 1)),
            task("device", ask("other-device", 4, device: "box")),
            row("words", asks: [("words-1", "2026-11-09T03:05:00Z"), ("words-2", "2026-11-09T03:06:00Z")]),
        ]
        let open = BotQuestions.open(rows: others + [task("mail", ask("older", 1))])
        // The oldest card of a screen; another display, another computer and other questions keep theirs.
        #expect(ids(open) == ["older", "other-display", "other-device", "words-1", "words-2"])
        // A chat still shows its own card.
        #expect(open.map(\.request.id).contains("newer"))
        #expect(BotQuestions.under(bot: "calendar", rows: others).map(\.request.id) == ["newer"])
        // Answered here, before the next listing: the newer card does not take its place.
        #expect(ids(open, answered: ["mail:older"]) == ["other-display", "other-device", "words-1", "words-2"])
        // Snoozed, it holds its screen's place in Snoozed only.
        let snoozed = BotQuestions.open(rows: others + [task("mail", ask("older", 1, until: "2026-11-09T05:00:00Z"))])
        #expect(ids(snoozed) == ["other-display", "other-device", "words-1", "words-2"])
        #expect(ids(snoozed, snoozed: true) == ["older"])
        // A teammate's older card for the same screen hides none of the viewer's.
        let theirs = BotQuestions.open(rows: others + [task("mail", ask("older", 1), owner: false)])
        #expect(ids(theirs).first == "newer")
    }

    /// Tasks lists nothing a Bot dispatched (#2708), so the Inbox files its questions under the Bot,
    /// as Desktop's #2774 does: never a group that reads as a Task the Tasks page does not have.
    private static func aBotsTaskQuestionIsInTheBotsGroup() {
        var bot = row("bot", asks: [("q-bot", "2026-11-09T03:01:00Z")])
        bot.avatar = "07-ada"
        // The pending listing: the rows that ask, then the parents above them up to the Bot.
        let rows = [
            row("canary", parent: "rollout", asks: [("q-canary", "2026-11-09T03:03:00Z")]),
            row("docs", parent: "bot", asks: [("q-docs", "2026-11-09T03:02:00Z")]),
            row("solo", asks: [("q-solo", "2026-11-09T03:04:00Z")]),
            bot,
            row("rollout", parent: "bot"),
        ]
        let groups = BotQuestions.grouped(BotQuestions.open(rows: rows))
        #expect(groups.map { $0.map(\.request.id) } == [["q-solo"], ["q-bot", "q-docs", "q-canary"]])
        #expect(groups[1].map(\.sourceId) == ["bot", "bot", "bot"])
        // Each row still answers, and opens, the Task that asked.
        #expect(groups[1].map(\.sessionId) == ["bot", "docs", "canary"])
        #expect(groups[1][0].bot == nil && groups[1][2].bot?.sessionId == "bot")
        #expect(groups[0][0].bot == nil && groups[0][0].sourceId == "solo")
    }

    private static func aMultiSelectOrSeveralQuestionsAreAForm() {
        func ask(_ request: AgentConversation.InputRequest) -> BotQuestion {
            BotQuestion(sessionId: "s", title: "Agent", request: request)
        }
        let single = ask(.init(id: "a", category: "preference", question: "Ship?", options: ["Yes", "No"], askedAt: nil))
        #expect(single.form == nil)
        var regions = AgentConversation.InputRequest(id: "b", category: "preference", question: "Which regions?",
                                                     options: ["us", "eu"], askedAt: nil)
        regions.multiSelect = true
        #expect(ask(regions).form?.first?.multiSelect == true)
        let data = #"{"id":"c","category":"preference","question":"Rollout","questions":[{"question":"Which regions?","options":["us","eu"],"multiSelect":true},{"question":"Keep the old cluster?","options":["Keep","Delete"]}]}"#
        let several = ask(try! JSONDecoder().decode(AgentConversation.InputRequest.self, from: Data(data.utf8)))
        let form = several.form!
        #expect(form.count == 2)
        var answers = QuestionForm(form, typed: true)
        answers.pick("us", at: 0)
        answers.pick("eu", at: 0)
        #expect(answers.left == 1)
        answers.pickOther(at: 1)
        answers.words[1] = " Keep "
        #expect(answers.left == 0)
        #expect(answers.answer
            == DecisionAnswer(questions: [DecisionAnswer(choices: ["us", "eu"]), DecisionAnswer(text: "Keep")]))
        // Each question keeps its own words: picking "Other" on one leaves another's as they are.
        answers.pickOther(at: 0)
        answers.words[0] = "ap-south"
        #expect(answers.words[1] == " Keep " && answers.left == 0)
        // "Other" is exclusive with the options, a multi-select's too, and an option unpicks it.
        #expect(answers.picked[0].isEmpty)
        answers.pick("eu", at: 0)
        #expect(!answers.other[0] && answers.picked[0] == ["eu"])
        var one = QuestionForm([form[0]], typed: true)
        one.pick("us", at: 0)
        #expect(one.answer == DecisionAnswer(choices: ["us"]))
        // With nothing to pick, the words are open from the start.
        let notes = AgentConversation.DecisionQuestion(question: "Notes?", options: nil, multiSelect: false)
        #expect(QuestionForm([form[0], notes], typed: true).other == [false, true])
        #expect(QuestionForm([notes], typed: true).other == [true])
        #expect(DecisionAnswer(choices: ["us"]).json == .object(["choices": .array([.string("us")])]))
        // Only the exact list the backend wrote out is dropped; a `---` of the agent's own stays.
        #expect(BotQuestion.writtenQuestions(form) == "\n\n---\n\n**1. Which regions?** (any number)\n- us\n- eu\n\n**2. Keep the old cluster?**\n- Keep\n- Delete")
        var ruled = AgentConversation.InputRequest(id: "e", category: "preference", question: "Rollout",
                                                   options: nil, askedAt: nil)
        ruled.questions = form
        ruled.body = "Findings.\n\n---\n\nRisks."
        #expect(ask(ruled).ownBody == "Findings.\n\n---\n\nRisks.")
        ruled.body = "Findings.\n\n---\n\nRisks." + BotQuestion.writtenQuestions(form)
        #expect(ask(ruled).ownBody == "Findings.\n\n---\n\nRisks.")
        ruled.body = BotQuestion.writtenQuestions(form)
        #expect(ask(ruled).ownBody == nil)
        var secret = AgentConversation.InputRequest(id: "d", category: "credential", question: "Which key?",
                                                    options: ["a", "b"], askedAt: nil)
        secret.multiSelect = true
        // Without a secret it is a choice like any other, picked with Send (#4029); a secret is never a form.
        #expect(ask(secret).form?.first?.options == ["a", "b"])
        secret.secretName = "API_KEY"
        #expect(ask(secret).form == nil)
    }

    private static func row(_ id: String, parent: String? = nil, owner: Bool = true,
                            asks: [(String, String)] = []) -> AgentConversation {
        var row = AgentConversation(sessionId: id, title: id, messageCount: 1, createdAt: .now, lastActiveAt: .now,
                                    isOwner: owner, parentSessionId: parent)
        row.inputRequests = asks.isEmpty ? nil : asks.map {
            .init(id: $0.0, category: "approval", question: "Ship?", options: ["Yes", "No"], askedAt: $0.1)
        }
        return row
    }

    private static func listsTheBotsQuestionsAtAnyDepth() {
        // The pending listing: rows that ask, then every parent above them, which ask nothing.
        let rows = [
            row("canary", parent: "rollout", asks: [("q-canary", "2026-11-09T03:03:00Z")]),
            row("docs", parent: "bot", asks: [("q-docs", "2026-11-09T03:01:00Z")]),
            row("bot", asks: [("q-bot", "2026-11-09T03:02:00Z")]),
            row("rollout", parent: "bot"),
        ]
        let questions = BotQuestions.under(bot: "bot", rows: rows)
        #expect(questions.map(\.request.id) == ["q-docs", "q-bot", "q-canary"])
        #expect(questions.map(\.sessionId) == ["docs", "bot", "canary"])
        #expect(questions[2].link(team: "t1").absoluteString == "https://nuphos.ai/teams/t1/agent/canary")
    }

    private static func leavesOutOtherBotsAndTeammates() {
        let rows = [
            row("elsewhere", parent: "other-bot", asks: [("q-1", "a")]),
            row("theirs", parent: "bot", owner: false, asks: [("q-2", "b")]),
            row("orphan", parent: "unlisted", asks: [("q-3", "c")]),
            // A parent loop never hangs the walk.
            row("loop-a", parent: "loop-b", asks: [("q-4", "d")]), row("loop-b", parent: "loop-a"),
        ]
        #expect(BotQuestions.under(bot: "bot", rows: rows).isEmpty)
    }

    private static func decodesTheOpenRequestsOfAListRow() {
        let json = """
        {"sessionId":"canary","title":"Canary","parentSessionId":"rollout","isOwner":true,
         "inputRequests":[{"id":"q-canary","category":"approval","question":"Ship?","options":["Yes"],
         "askedAt":"2026-11-09T03:03:00Z","status":"open"}]}
        """
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let decoded = try! decoder.decode(AgentConversation.self, from: Data(json.utf8))
        #expect(decoded.inputRequests?.first?.options == ["Yes"])
        #expect(BotQuestions.under(bot: "rollout", rows: [decoded]).map(\.id) == ["canary:q-canary"])
    }

    private static func decodesTheDesktopAComputerQuestionHandsOver() {
        let json = """
        {"sessionId":"chat","title":"Chat","isOwner":true,
         "inputRequests":[{"id":"q-1","category":"computer","question":"Sign in","options":["I'm done","Skip"],
         "desktop":{"deviceId":"box-1","display":2,"title":"Studio Box · :2"},
         "askedAt":"2026-11-09T03:03:00Z","status":"open"}]}
        """
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let decoded = try! decoder.decode(AgentConversation.self, from: Data(json.utf8))
        let request = decoded.inputRequests?.first
        #expect(request?.desktop == AgentConversation.ComputerDesktop(deviceId: "box-1", display: 2, title: "Studio Box · :2"))
        #expect(request?.options == ["I'm done", "Skip"])
    }

    private static func theInboxListsEveryOwnQuestionOnce() {
        // A row also listed as another row's parent is read once; a teammate's row is not the viewer's.
        let rows = [
            row("deploy", parent: "bot", asks: [("q-2", "2026-11-09T03:02:00Z"), ("q-1", "2026-11-09T03:01:00Z")]),
            row("bot", asks: [("q-3", "2026-11-09T03:03:00Z")]),
            row("deploy", parent: "bot", asks: [("q-2", "2026-11-09T03:02:00Z")]),
            row("theirs", owner: false, asks: [("q-4", "2026-11-09T03:04:00Z")]),
        ]
        #expect(BotQuestions.open(rows: rows).map(\.request.id) == ["q-1", "q-2", "q-3"])
    }

    private static func keepsTheBodyTheAgentWroteToDecideFrom() {
        let decoder = JSONDecoder()
        let withBody = #"{"id":"q","question":"Direction OK?","body":"**Why:** see [#412](https://example.com/412)"}"#
        let request = try! decoder.decode(AgentConversation.InputRequest.self, from: Data(withBody.utf8))
        #expect(request.body == "**Why:** see [#412](https://example.com/412)")
        let plain = try! decoder.decode(AgentConversation.InputRequest.self, from: Data(#"{"id":"q","question":"Ship?"}"#.utf8))
        #expect(plain.body == nil)
    }

    /// The listing names the secret, so a Bot's chat asks for it as the task does.
    private static func aSecretRequestDrawsTheSecureInputCard() {
        func ask(_ json: String) -> BotQuestion {
            BotQuestion(sessionId: "s", title: "Agent", request: try! JSONDecoder().decode(
                AgentConversation.InputRequest.self, from: Data(json.utf8)))
        }
        let part = ask(#"{"id":"r","category":"credential","question":"The API needs a key.","secretName":"API_KEY"}"#).secretPart
        #expect(part?.secretRequest?.name == "API_KEY")
        #expect(part?.secretRequest?.reason == "The API needs a key.")
        // Its request is the one the card closes once the value is saved.
        #expect(part?.decisionRequestId == "r")
        #expect(ask(#"{"id":"r","category":"credential","question":"Sign in."}"#).secretPart == nil)
        #expect(ask(#"{"id":"r","category":"credential","question":"Key?","secretName":"not a name"}"#).secretPart == nil)
    }

    /// A connector's value is sealed by the backend, so the card the Inbox draws says so too.
    private static func aSecretSealedForAConnectorKeepsItOnItsCard() {
        func ask(_ json: String) -> BotQuestion {
            BotQuestion(sessionId: "s", title: "Agent", request: try! JSONDecoder().decode(
                AgentConversation.InputRequest.self, from: Data(json.utf8)))
        }
        #expect(ask(#"{"id":"r","category":"credential","question":"Connecting the MCP server needs its API key.","secretName":"MCP_API_KEY","forConnector":true}"#)
            .secretPart?.secretRequest?.forConnector == true)
        #expect(ask(#"{"id":"r","category":"credential","question":"The API needs a key.","secretName":"API_KEY"}"#)
            .secretPart?.secretRequest?.forConnector == false)
    }

    /// A web form's details are asked in one card, so the Inbox and a Bot's chat draw every field and the site.
    private static func aFormRequestDrawsItsFieldsAndSite() {
        let request = try! JSONDecoder().decode(AgentConversation.InputRequest.self, from: Data(#"""
            {"id":"r","category":"credential","question":"The lookup needs these.","secretName":"CLINIC_LOOKUP",
             "fields":[{"name":"NATIONAL_ID","label":"ID number"},{"name":"BIRTH_DATE","label":"Date of birth"}],
             "site":"www.clinic.example"}
            """#.utf8))
        let secret = BotQuestion(sessionId: "s", title: "Agent", request: request).secretPart?.secretRequest
        #expect(secret?.name == "CLINIC_LOOKUP")
        #expect(secret?.fields?.map(\.name) == ["NATIONAL_ID", "BIRTH_DATE"])
        #expect(secret?.fields?.map(\.label) == ["ID number", "Date of birth"])
        #expect(secret?.site == "www.clinic.example")
    }

    private static func aPlanOrASecretIsNeverAnsweredInWords() {
        func ask(_ category: String, planId: String? = nil) -> BotQuestion {
            BotQuestion(sessionId: "s", title: "Agent", request: .init(
                id: "r", category: category, question: "Go?", options: ["Approve", "Reject"], askedAt: nil, planId: planId))
        }
        #expect(ask("preference").typed)
        #expect(!ask("approval", planId: "p1").typed)
        // A credential question with options is a choice like any other; only its secret card takes no words (#4029).
        #expect(ask("credential").typed)
        var secret = ask("credential").request
        secret.secretName = "DEPLOY_TOKEN"
        #expect(!BotQuestion(sessionId: "s", title: "Agent", request: secret).typed)
        // Without options it asks for the value itself, which is never typed into the chat.
        let bare = AgentConversation.InputRequest(id: "r", category: "credential", question: "Key?", options: nil, askedAt: nil)
        #expect(!BotQuestion(sessionId: "s", title: "Agent", request: bare).typed)
        // An integration question naming nothing to select, e.g. a service with no connector, takes words.
        #expect(ask("integration").typed)
        let plan = try! JSONDecoder().decode(
            AgentConversation.InputRequest.self, from: Data(#"{"id":"r","question":"Approve?","planId":"p1"}"#.utf8))
        #expect(plan.planId == "p1")
    }

    /// No open question is left without a way to answer it on its card: options or words beside Snooze and Dismiss,
    /// a form, a secure card or a picker, never "answer it elsewhere". Only a custom MCP sign-in is finished on Desktop.
    private static func everyOpenQuestionIsAnsweredOnItsCard() {
        func ask(_ json: String) -> BotQuestion {
            BotQuestion(sessionId: "s", title: "Agent", request: try! JSONDecoder().decode(
                AgentConversation.InputRequest.self, from: Data(json.utf8)))
        }
        // A sign-in status card: a credential with options and no secret is answered with them, or in words (#4029).
        let signedIn = ask(#"{"id":"q","category":"credential","question":"Sign in?","options":["Signed in","Not now"]}"#)
        #expect(signedIn.options == ["Signed in", "Not now"] && signedIn.typed)
        // An integration naming no provider keeps its options and its words.
        let play = ask(#"{"id":"q","category":"integration","question":"Play review?","options":["I check","Wait"]}"#)
        #expect(play.options == ["I check", "Wait"] && play.typed)
        // A question with a markdown body and no options is answered in words.
        let repo = ask(#"{"id":"q","category":"preference","question":"Which repo?","body":"**Done**: `x`\n1. repo"}"#)
        #expect(repo.options == [] && repo.typed && repo.ownBody != nil)
        let plan = ask(#"{"id":"q","category":"approval","question":"Ship?","options":["Approve","Reject"],"planId":"p"}"#)
        #expect(plan.options == ["Approve", "Reject"])
        for question in [signedIn, play, repo, plan,
                         ask(#"{"id":"q","category":"credential","question":"Key?","secretName":"API_KEY"}"#),
                         ask(#"{"id":"q","category":"integration","question":"GCP?","providers":["gcp"]}"#),
                         ask(#"{"id":"q","category":"preference","question":"?","questions":[{"question":"A?","options":["1","2"],"multiSelect":true}]}"#)] {
            #expect(!question.request.question.isEmpty)
            #expect(question.options != nil || question.form != nil || question.secretPart != nil || question.connectable,
                         "\(question.request.category ?? "") has no way to be answered on its card")
        }
    }

    /// The server refuses an answer to a question that signs in to a custom MCP server, so the card offers none (#7519).
    private static func aCustomMcpSignInTakesNoAnswerOnThePhone() {
        func ask(_ rest: String, category: String = "integration") -> BotQuestion {
            BotQuestion(sessionId: "s", title: "Agent", request: try! JSONDecoder().decode(
                AgentConversation.InputRequest.self, from: Data(#"{"id":"q","category":"\#(category)","question":"Sign in to Acme Docs"\#(rest)}"#.utf8)))
        }
        let mcp = #","credentials":[{"provider":"mcp","id":"64b000000000000000007519"}]"#
        let mixed = #","credentials":[{"provider":"personal","id":"github"},{"provider":"mcp","id":"64b000000000000000007519"}]"#
        for rest in [mcp, mixed, mcp + #","options":["Signed in","Not now"]"#,
                     mcp + #","options":["A","B"],"multiSelect":true"#,
                     mcp + #","questions":[{"question":"A?","options":["1","2"]}]"#] {
            let question = ask(rest)
            #expect(!question.typed, "a text box shows for \(rest)")
            #expect(question.options == nil, "option buttons show for \(rest)")
            #expect(question.form == nil, "a form shows for \(rest)")
            #expect(!question.connectable, "a credential picker shows for \(rest)")
        }
        // Only an integration question is refused: any other category keeps its words.
        #expect(ask(mcp, category: "preference").typed)
    }

    private static func aQuestionNamingTheMembersOwnCredentialIsConnectable() {
        func ask(_ json: String) -> BotQuestion {
            BotQuestion(sessionId: "s", title: "Agent", request: try! JSONDecoder().decode(
                AgentConversation.InputRequest.self, from: Data(json.utf8)))
        }
        let own = ask(#"{"id":"q","category":"integration","question":"?","credentials":[{"provider":"personal","id":"github"}]}"#)
        #expect(own.personalCredentials == ["github"] && own.connectable)
        // The card names the product, as the Connectors page does; an id it does not list stays as is.
        #expect(own.personalCredentialNames == "GitHub")
        let google = ask(#"{"id":"q","category":"integration","question":"?","credentials":[{"provider":"personal","id":"gmail"},{"provider":"personal","id":"google-drive"},{"provider":"personal","id":"foo"}]}"#)
        #expect(google.personalCredentialNames == "Gmail and Google Drive and foo")
        #expect(ask(#"{"id":"q","category":"integration","question":"?","providers":["github"]}"#).connectable)
        // A mix of providers and credentials, or a team credential named, gets no card in the Inbox.
        #expect(!ask(#"{"id":"q","category":"integration","question":"?","providers":["github"],"credentials":[{"provider":"personal","id":"github"}]}"#).connectable)
        #expect(!ask(#"{"id":"q","category":"integration","question":"?","credentials":[{"provider":"github","id":"166"}]}"#).connectable)
        // Naming no provider, it is answered in words, never by a picker no selection can answer it from.
        let unnamed = ask(#"{"id":"q","category":"integration","question":"Play Console?"}"#)
        #expect(!unnamed.connectable && unnamed.typed)
        #expect(!ask(#"{"id":"q","category":"integration","question":"?","providers":[]}"#).connectable)
        #expect(!ask(#"{"id":"q","category":"integration","question":"?","providers":["github"]}"#).typed)
    }
}
