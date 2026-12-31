import Foundation

extension AgentConversation.DecisionQuestion {
    /// The options as a card shows them, without empty ones.
    var readOptions: [String] {
        (options ?? []).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    }

    /// The question, and what follows it: "Ship it when? Thursday leaves a day to roll back." asks in
    /// its first sentence and explains in the rest. Only a question mark or a line break splits it.
    var asked: (title: String, context: String?) {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let end = text.range(of: #"\?\s+|？\s*|\n+"#, options: .regularExpression), end.upperBound < text.endIndex else {
            return (text, nil)
        }
        let title = text[..<end.upperBound].trimmingCharacters(in: .whitespacesAndNewlines)
        return (title, String(text[end.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines))
    }
}

extension BotQuestion {
    /// What its card says is waiting, and which sheet answers it.
    enum Kind: Equatable, Sendable {
        case questions(Int), secret, connection, computer
    }

    var kind: Kind {
        if request.desktop != nil { return .computer }
        if secretPart != nil { return .secret }
        if connectable || signsInOnDesktop { return .connection }
        return .questions(choices?.count ?? 1)
    }

    /// One line of what the agent found: the first line of its body that says something, as plain
    /// text. Headings count only when nothing else does; code, tables, rules and images never do.
    var conclusion: String? { ownBody.flatMap(Self.conclusion) }

    static func conclusion(_ body: String) -> String? {
        var heading: String?
        var fenced = false
        for line in body.split(separator: "\n") {
            let line = line.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") || line.hasPrefix("~~~") { fenced.toggle(); continue }
            if fenced || line.hasPrefix("|") || line.hasPrefix("![") || line.hasPrefix("<") { continue }
            let text = plain(line)
            // A rule, or marks alone, says nothing.
            guard text.contains(where: { $0.isLetter || $0.isNumber }) else { continue }
            if line.hasPrefix("#") { heading = heading ?? text; continue }
            return text
        }
        return heading
    }

    /// A markdown line without its marks.
    private static func plain(_ line: String) -> String {
        [(#"^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)+"#, ""),
         (#"!?\[([^\]]*)\]\([^)]*\)"#, "$1"),
         (#"(\*\*|__|~~|`)"#, ""),
         (#"(?<![\w*])\*(\S(?:[^*]*\S)?)\*(?![\w*])"#, "$1"),
         (#"(?<!\w)_(\S(?:[^_]*\S)?)_(?!\w)"#, "$1")]
            .reduce(line) { $0.replacingOccurrences(of: $1.0, with: $1.1, options: .regularExpression) }
            .trimmingCharacters(in: .whitespaces)
    }

    /// The body behind "Background" where the conclusion is already in view: without the paragraph
    /// that says it, and nil when that was all. A paragraph with a link or code stays: the
    /// conclusion is plain text, and only the body can be tapped.
    var background: String? {
        guard let body = ownBody, let conclusion else { return ownBody }
        let parts = body.components(separatedBy: "\n\n")
        guard Self.plain(parts[0].trimmingCharacters(in: .whitespacesAndNewlines)) == conclusion,
              !["](", "://", "`"].contains(where: parts[0].contains) else { return body }
        let rest = parts.dropFirst().joined(separator: "\n\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return rest.isEmpty ? nil : rest
    }
}

extension QuestionForm {
    /// Picks an option in the sheet, which sends nothing yet: tapping the picked one again keeps it,
    /// except where any number can be picked.
    mutating func choose(_ option: String, at index: Int) {
        if questions[index].multiSelect != true, !other[index], picked[index] == [option] { return }
        pick(option, at: index)
    }

    /// What the review and the answered line show for one question.
    func shown(_ index: Int) -> String {
        other[index] ? words[index].trimmingCharacters(in: .whitespacesAndNewlines)
            : picked[index].joined(separator: ", ")
    }
}

/// A card's answer given here, shown as the viewer's replies until the server returns the reply posts.
struct SubmittedAnswer: Equatable, Identifiable, Sendable {
    struct Line: Equatable, Sendable {
        let question: String
        let answer: String
    }

    /// The request it answers.
    let id: String
    var lines: [Line] = []
    /// Who asked, as the reply quotes them.
    var author = ""
    /// A secret was saved, which no post records: one line says so.
    var note: String? = nil
    let at: Date?

    init(id: String, lines: [Line] = [], note: String? = nil, at: Date?) {
        self.id = id
        self.lines = lines
        self.note = note
        self.at = at
    }

    /// `form`'s answers, before the server records them.
    init?(_ question: BotQuestion, answer: DecisionAnswer, at: Date) {
        guard let questions = question.choices, !questions.isEmpty else { return nil }
        let answers = answer.questions ?? [answer]
        guard answers.count == questions.count else { return nil }
        self.init(id: question.request.id, lines: zip(questions, answers).map { asked, answer in
            Line(question: asked.question,
                 answer: answer.text ?? (answer.choices ?? []).joined(separator: ", "))
        }, at: at)
        author = question.title.isEmpty ? "Nuphos agent" : question.title
    }

    /// One reply per question, as the server records them.
    func replies(by viewerId: String) -> [ChannelPost] {
        lines.enumerated().map { index, line in
            var post = ChannelPost(id: "submitted.\(id).\(index)", senderId: viewerId, isAgent: false, name: "You",
                                   text: line.answer, sentAt: at,
                                   replyTo: ChannelReply(id: id, authorName: author, text: line.question))
            post.unstored = true
            return post
        }
    }

}

/// Where a question's sheet is: its answers so far, and which question it shows.
struct QuestionDraft: Equatable {
    var form: QuestionForm
    /// The question shown; `form.questions.count` is the review of several answers.
    var step = 0
    /// The shown question was opened from the review, which it goes back to.
    var editing = false

    init(_ question: BotQuestion) {
        form = QuestionForm(question.choices ?? [], typed: question.typed)
    }

    var reviewing: Bool { form.questions.count > 1 && step == form.questions.count }
    /// Only one question is asked, or this is the last look at several: its button sends.
    var sends: Bool { form.questions.count <= 1 || reviewing }

    /// The next question, or back to the review the shown one was opened from.
    mutating func advance() {
        step = editing ? form.questions.count : step + 1
        editing = false
    }

    mutating func edit(_ index: Int) {
        step = index
        editing = true
    }
}
