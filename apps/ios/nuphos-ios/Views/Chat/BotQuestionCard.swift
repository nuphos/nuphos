import SwiftUI

/// A card answered in this chat, in one line; it opens to each question and its answer.
struct SubmittedLine: View {
    let answer: SubmittedAnswer
    @State private var open = false
    @Environment(\.transcriptReadingInteraction) private var readingInteraction

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if answer.lines.isEmpty {
                line.frame(minHeight: 44)
            } else {
                Button { disclose(readingInteraction) { open.toggle() } } label: {
                    HStack(spacing: 8) {
                        line
                        LucideIcon(open ? "chevron-up" : "chevron-down", size: 16).foregroundStyle(Theme.muted)
                    }
                    .frame(minHeight: open ? 20 : 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("channel.submitted.toggle")
                .accessibilityValue(open ? Text("Expanded") : Text("Collapsed"))
            }
            if open {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array(answer.lines.enumerated()), id: \.offset) { _, line in
                        VStack(alignment: .leading, spacing: 2) {
                            if !line.question.isEmpty {
                                Text(line.question).font(.system(size: 13)).foregroundStyle(Theme.muted)
                            }
                            Text(line.answer).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading)
                                .textSelection(.enabled)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.top, 14)
            }
        }
        .padding(open ? 16 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(RaisedWhen(on: open))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("channel.submitted")
    }

    private var line: some View {
        HStack(spacing: 8) {
            LucideIcon("check", size: 16).foregroundStyle(Theme.success)
            HStack(spacing: 4) {
                Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.heading)
                if let at = answer.at {
                    Text(verbatim: "· \(at.formatted(date: .omitted, time: .shortened))")
                        .font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(1).layoutPriority(1)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var title: String {
        answer.note ?? (answer.lines.count == 1 ? String(localized: "You answered 1 question")
            : String(localized: "You answered \(answer.lines.count) questions"))
    }
}

private struct RaisedWhen: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View { if on { content.raisedCard() } else { content } }
}

/// A question card's options, one design for every question. One question with one answer is
/// answered by a tap: its options, "Other…" and `trailing` (Snooze and Dismiss) one wrapping row of
/// the same pill. A multi-select, or several questions, is a form: each question picks its options or
/// "Other" with its words under it, and one footer, `QuestionFooter`, sends them. Here and in the
/// Inbox; the desktop's `DecisionOptions`.
struct QuestionOptions<Trailing: View>: View {
    @Binding var form: QuestionForm
    /// It may be answered in words, with "Other…".
    let typed: Bool
    let onSubmit: (DecisionAnswer) -> Void
    /// Off where the caller pins the footer apart, as the iPhone Inbox does.
    var footer = true
    /// "Other…" may be dictated, as the Inbox, which has no composer, lets it be.
    var voice: AnswerVoice? = nil
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(form.questions.indices, id: \.self) { index in
                question(index).padding(.top, index > 0 ? 24 : 0)
            }
            if footer, !form.instant {
                QuestionFooter(form: form, dictating: voice?.input.dictation != nil, onSubmit: onSubmit, trailing: trailing)
                    .padding(.top, 16)
            }
        }
    }

    private func question(_ index: Int) -> some View {
        let options = form.questions[index].options ?? []
        return VStack(alignment: .leading, spacing: 0) {
            if form.questions.count > 1 {
                QuestionHeader(number: index + 1, question: form.questions[index], answered: form.answered(index))
                    .padding(.bottom, 12)
            }
            FlowLayout(spacing: 8) {
                ForEach(options, id: \.self) { option in
                    QuestionPill(title: option, checked: form.instant ? nil : form.picked[index].contains(option)) {
                        if form.instant { return onSubmit(DecisionAnswer(choices: [option])) }
                        form.pick(option, at: index)
                    }
                }
                if typed, !options.isEmpty {
                    if form.instant {
                        QuestionPill(title: String(localized: "Other…"), on: form.other[index]) { form.pickOther(at: index) }
                    } else {
                        QuestionPill(title: form.other[index] ? String(localized: "Other") : String(localized: "Other…"),
                                     checked: form.other[index]) { form.pickOther(at: index) }
                    }
                }
                if form.instant { trailing() }
            }
            if form.other[index] {
                // Focused only when "Other…" opened it; a question with nothing to pick shows it from the
                // start, unfocused. A form's words have no send of their own: Return sends a complete card.
                OtherField(words: $form.words[index], focus: !options.isEmpty, arrow: form.instant,
                           voice: voice?.at(index)) {
                    if form.left == 0 { onSubmit(form.answer) }
                }
                .padding(.top, 10)
            }
        }
    }
}

/// A form's one footer: `trailing` (Snooze and Dismiss), then Send, which says how many questions
/// are left until every one is answered. It waits for a take to end, whose words are not in `form` yet.
struct QuestionFooter<Trailing: View>: View {
    let form: QuestionForm
    var dictating = false
    let onSubmit: (DecisionAnswer) -> Void
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        let ready = form.left == 0
        HStack(spacing: 8) {
            trailing()
            Spacer(minLength: 0)
            Button { onSubmit(form.answer) } label: {
                Text(ready ? "Send" : "Answer \(form.left) more")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(ready ? Theme.surface : Theme.muted)
                    .lineLimit(1)
                    .padding(.horizontal, ready ? 18 : 16)
                    .frame(minHeight: 44)
                    .background(ready ? Theme.heading : Theme.sunken, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(ready ? .clear : Theme.hairline, lineWidth: 1))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!ready || dictating)
            .accessibilityIdentifier("question.send")
        }
    }
}

/// A form question's heading: its number in a ring until it is answered, then a check.
private struct QuestionHeader: View {
    let number: Int
    let question: AgentConversation.DecisionQuestion
    let answered: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            ZStack {
                if answered {
                    Circle().fill(Theme.heading)
                    LucideIcon("check").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.surface)
                } else {
                    Circle().strokeBorder(Theme.stamp, lineWidth: 1.5)
                    Text(verbatim: "\(number)").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.muted)
                }
            }
            .frame(width: 20, height: 20)
            .accessibilityHidden(true)
            Text(question.question)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.heading)
                .frame(maxWidth: .infinity, alignment: .leading)
            if question.multiSelect == true {
                Text("Choose any").font(.system(size: 13)).foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(answered ? Text("Answered") : Text(""))
    }
}

/// "Other"'s words, focused when it is picked rather than shown from the start.
private struct OtherField: View {
    @Binding var words: String
    let focus: Bool
    let arrow: Bool
    let voice: AnswerVoice?
    let send: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        AnswerField(words: $words, focused: $focused, arrow: arrow, voice: voice, send: send)
            // Drawn again mid-take, as when the window's width changes, the keyboard stays down.
            .onAppear { if focus, voice?.dictation == nil { focused = true } }
    }
}

/// An option, the same pill for every one as Paper draws it: the raised surface, a hairline ring and
/// a soft shadow, radius 9, hugging its words. `checked`, it is picked rather than sent: a check once picked.
struct QuestionPill: View {
    let title: String
    var checked: Bool?
    /// Its box is open, as a one-tap question's "Other…" while typing or Dismiss while asking for the reason.
    var on = false
    let action: () -> Void

    var body: some View {
        Button(action: action) { QuestionPillLabel(title: title, checked: checked, on: on) }
            .buttonStyle(.plain)
            .accessibilityAddTraits(checked == true || on ? .isSelected : [])
    }
}

/// The pill itself, for a button or a menu's label, as Snooze's.
struct QuestionPillLabel: View {
    let title: String
    var checked: Bool?
    var on = false
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        HStack(spacing: 6) {
            if checked == true { LucideIcon("check").font(.system(size: 14, weight: .semibold)) }
            Text(title).font(.system(size: 15)).multilineTextAlignment(.leading)
        }
        .foregroundStyle(Theme.heading)
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .frame(minHeight: 44)
        .background(on ? Theme.control : Theme.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Theme.hairline, lineWidth: 1))
        .shadow(color: .black.opacity(0.04), radius: 1, y: 1)
        .shadow(color: .black.opacity(0.06), radius: 4, y: 3)
        .contentShape(Rectangle())
        .opacity(enabled ? 1 : 0.4)
    }
}

/// Its views left to right, wrapping onto the next line when the width runs out.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    /// Each line sits against the trailing edge, as under your own post.
    var trailing = false

    private func rows(_ width: CGFloat, _ subviews: Subviews) -> [[(index: Int, size: CGSize)]] {
        var rows: [[(index: Int, size: CGSize)]] = [[]]
        var x: CGFloat = 0
        for (index, subview) in subviews.enumerated() {
            let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width {
                rows.append([])
                x = 0
            }
            rows[rows.count - 1].append((index, size))
            x += size.width + spacing
        }
        return rows
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let rows = rows(width, subviews)
        let height = rows.map { $0.map(\.size.height).max() ?? 0 }.reduce(0, +) + spacing * CGFloat(max(rows.count - 1, 0))
        let widest = rows.map { $0.map(\.size.width).reduce(0, +) + spacing * CGFloat(max($0.count - 1, 0)) }.max() ?? 0
        return CGSize(width: proposal.width ?? widest, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(bounds.width, subviews) {
            let used = row.map(\.size.width).reduce(0, +) + spacing * CGFloat(max(row.count - 1, 0))
            var x = trailing ? bounds.maxX - used : bounds.minX
            let height = row.map(\.size.height).max() ?? 0
            for item in row {
                subviews[item.index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(item.size))
                x += item.size.width + spacing
            }
            y += height + spacing
        }
    }
}
