import Foundation
import Testing
@testable import nuphos_ios

/// What a Bot chat's question card reads out of the agent's own words.
enum QuestionReadingTests {
    @Test static func splitsAQuestionFromItsContext() {
        func asked(_ text: String) -> [String?] {
            let read = AgentConversation.DecisionQuestion(question: text).asked
            return [read.title, read.context]
        }
        #expect(asked("Ship it when? Thursday leaves a day to roll back.") == ["Ship it when?", "Thursday leaves a day to roll back."])
        #expect(asked("什麼時候上線？週四還有一天可以回滾。") == ["什麼時候上線？", "週四還有一天可以回滾。"])
        #expect(asked("Pick a region\nLogs are in US West.") == ["Pick a region", "Logs are in US West."])
        #expect(asked("Roll out 1.4 to production?") == ["Roll out 1.4 to production?", nil])
        #expect(asked("Open https://example.com/?a=1 now?") == ["Open https://example.com/?a=1 now?", nil])
    }

    @Test static func takesTheConclusionFromTheBody() {
        #expect(BotQuestion.conclusion("## Result\n\nChecks **passed**. See [the run](https://example.com).\n\nMore.") == "Checks passed. See the run.")
        #expect(BotQuestion.conclusion("```\nlog\n```\n| a | b |\n|---|---|\n- [x] Safe to `ship`") == "Safe to ship")
        #expect(BotQuestion.conclusion("# Only a heading\n---") == "Only a heading")
        #expect(BotQuestion.conclusion("Set `snake_case_name` to 2 * 3 * 4") == "Set snake_case_name to 2 * 3 * 4")
        #expect(BotQuestion.conclusion("---\n\n") == nil)
    }

    private static func question(_ json: String) -> BotQuestion {
        BotQuestion(sessionId: "s", title: "Agent", request: try! JSONDecoder().decode(
            AgentConversation.InputRequest.self, from: Data(json.utf8)))
    }

    @Test static func leavesTheConclusionOutOfTheBackground() {
        func background(_ body: String) -> String? {
            let json = try! JSONSerialization.data(withJSONObject: [
                "id": "q", "category": "approval", "question": "?", "body": body])
            return question(String(decoding: json, as: UTF8.self)).background
        }
        #expect(background("Checks **passed**.\n\nTwo are slow.") == "Two are slow.")
        #expect(background("Checks passed.") == nil)
        #expect(background("Checks passed.\nTwo are slow.") == "Checks passed.\nTwo are slow.")
        #expect(background("## Result\n\nChecks passed.") == "## Result\n\nChecks passed.")
        // What can be tapped stays.
        #expect(background("[Checks](https://ci.example.com) passed.") == "[Checks](https://ci.example.com) passed.")
    }

    @Test static func namesWhatEachCardWaitsFor() {
        #expect(question(#"{"id":"q","category":"approval","question":"?","options":["A"]}"#).kind == .questions(1))
        #expect(question(#"{"id":"q","category":"approval","question":"T","questions":[{"question":"A?","options":["x"]},{"question":"B?","options":["y"]}]}"#).kind == .questions(2))
        #expect(question(#"{"id":"q","category":"credential","question":"?","secretName":"KEY"}"#).kind == .secret)
        #expect(question(#"{"id":"q","category":"integration","question":"?","credentials":[{"provider":"personal","id":"github"}]}"#).kind == .connection)
        #expect(question(#"{"id":"q","category":"computer","question":"?","desktop":{"deviceId":"d","display":1,"title":"Box"}}"#).kind == .computer)
    }

    @Test static func keepsOptionsVerbatimAndStartsEmpty() {
        let options = ["Now", "Later (Recommended)", "明天（建議）"]
        let single = AgentConversation.DecisionQuestion(question: "When?", options: options)
        let multi = AgentConversation.DecisionQuestion(question: "Dates?", options: options, multiSelect: true)
        var form = QuestionForm([single, multi], typed: true)
        #expect(single.readOptions == options)
        #expect(form.picked == [[], []])
        form.choose(options[1], at: 0)
        form.choose(options[2], at: 1)
        #expect(form.shown(0) == options[1])
        #expect(form.shown(1) == options[2])
        form.choose(options[2], at: 1)
        #expect(form.picked[1].isEmpty)
    }

    @Test static func recordsAnAnswerVerbatim() {
        let asked = question(#"{"id":"q","category":"approval","question":"T","questions":[{"question":"When? Soon.","options":["Now (Recommended)"]},{"question":"Who?","options":["Ann"]}]}"#)
        let answer = DecisionAnswer(questions: [DecisionAnswer(choices: ["Now (Recommended)"]), DecisionAnswer(text: "Bob")])
        let line = SubmittedAnswer(asked, answer: answer, at: .now)
        #expect(line?.lines == [.init(question: "When? Soon.", answer: "Now (Recommended)"), .init(question: "Who?", answer: "Bob")])
        let replies = line?.replies(by: "me") ?? []
        #expect(replies.map(\.text) == ["Now (Recommended)", "Bob"])
        #expect(replies.allSatisfy { $0.replyTo?.id == "q" && !$0.stored && $0.isMine(viewerId: "me") })
        // One that answers fewer questions than asked is not a record of them.
        #expect(SubmittedAnswer(asked, answer: DecisionAnswer(text: "x"), at: .now) == nil)
    }
}
