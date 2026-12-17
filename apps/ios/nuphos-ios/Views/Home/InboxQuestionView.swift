import MarkdownView
import SwiftUI

/// One Inbox question: who asked (the name opens that Bot or Task), when, the
/// question and its markdown body, then its answers, `QuestionOptions`. A one-tap question's options,
/// "Other…", "Snooze" and "Dismiss" are one row of the same pill, pinned to the bottom on iPhone; a
/// form's questions scroll, and its footer (Snooze, Dismiss and Send) is pinned there, above the
/// keyboard. Snooze sets it aside until one of its times; Dismiss asks for an optional reason. An
/// integration question and a plan keep their own controls, Snooze and Dismiss under them. A secret
/// is asked for with the task's own `SecretCard`, which says the question itself.
struct InboxQuestionView: View {
    let inbox: OpenQuestions
    let question: BotQuestion
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.openURL) private var openURL
    /// "Dismiss" was tapped: the reason box and its Dismiss show.
    @State private var dismissing = false
    @State private var reason = ""
    @State private var form: QuestionForm
    @FocusState private var focused: Bool

    init(inbox: OpenQuestions, question: BotQuestion) {
        self.inbox = inbox
        self.question = question
        _form = State(initialValue: QuestionForm(question.choices ?? [], typed: question.typed))
    }

    private var wide: Bool { sizeClass == .regular }

    /// On iPhone a one-tap question's options sit at the bottom under the question; a form's
    /// questions scroll with it, as they may not fit there, and its footer stays at the bottom,
    /// above the keyboard.
    private var instant: Bool { question.choices != nil && form.instant }

    /// Margins: iPhone 20 at the sides, right under the bar; iPad 56 and 25 from the top. A wide
    /// iPhone, as iPhone Duo's inner display, takes 40 / 16 and 51 from the top: the 16 is past the
    /// Duo's status column, which the safe area already keeps clear.
    private var margins: (top: CGFloat, leading: CGFloat, trailing: CGFloat) {
        guard wide else { return (0, 20, 20) }
        return UIDevice.current.userInterfaceIdiom == .pad ? (25, 56, 56) : (51, 40, 16)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                source
                if question.secretPart == nil {
                    Text(question.request.question)
                        .font(.system(size: 22, weight: .semibold))
                        .tracking(-0.2)
                        .lineSpacing(3)
                        .foregroundStyle(Theme.heading)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("inbox.title")
                        .padding(.top, 10)
                }
                if let body = question.ownBody {
                    AssistantMarkdown(text: body, theme: Self.bodyTheme, onLink: open(link:), resolveTransfer: inbox.transferGroup)
                        .padding(.top, 18)
                        .accessibilityIdentifier("inbox.body")
                }
                if let files = question.request.files, !files.isEmpty {
                    TransferCard(groupIds: files, fromUser: false, resolve: inbox.transferGroup)
                        .padding(.top, 18)
                }
                if let desktop = question.request.desktop {
                    ComputerPreview(teamId: inbox.teamId, sessionId: question.sessionId, desktop: desktop) {
                        answer(DecisionAnswer(choices: [question.request.options?.first ?? "I'm done"]))
                    }
                    .padding(.top, 18)
                }
                if wide || !instant { answers.padding(.top, 24) }
                if let failure = inbox.failures[question.id] {
                    Label("Couldn't send the answer · \(failure)", image: "lucide-circle-alert")
                        .font(Theme.Text.caption)
                        .foregroundStyle(.red)
                        .padding(.top, 12)
                        .accessibilityIdentifier("inbox.failure")
                }
            }
            .padding(.leading, margins.leading)
            .padding(.trailing, margins.trailing)
            .padding(.top, margins.top)
            .padding(.bottom, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.canvas.ignoresSafeArea())
        // Wide, the list and the question share the canvas: a hairline parts them.
        .overlay(alignment: .leading) {
            if wide { Theme.separator.frame(width: 0.5).ignoresSafeArea() }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !wide, question.choices != nil {
                VStack(alignment: .leading, spacing: 0) {
                    if instant { answers } else { QuestionFooter(form: form, onSubmit: answer) { setAside } }
                    if dismissing, !instant { reasonField.padding(.top, 10) }
                }
                .padding(.horizontal, 20)
                .padding(.top, 12)
                .background(Theme.canvas)
            }
        }
        .animation(.snappy, value: dismissing)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            if !wide {
                ToolbarItem(placement: .topBarTrailing) {
                    DesignButton("Open \(question.title)", image: "lucide-arrow-up-right") { open(link: question.link(team: inbox.teamId)) }
                }
            }
        }
    }

    /// The body as the design sets it: 15pt in the body color, 12 between paragraphs and 8 between list items.
    static var bodyTheme: MarkdownTheme {
        var theme = AssistantMarkdown.theme
        #if canImport(UIKit)
        theme.colors.body = UIColor(Theme.body)
        theme.fonts.body = Theme.Text.uiFont(.subheadline)
        theme.fonts.bold = Theme.Text.uiFont(.subheadline, weight: .semibold)
        theme.fonts.italic = Theme.Text.italicUIFont(.subheadline)
        #endif
        theme.spacings.paragraph = 12
        theme.spacings.list = 8
        theme.sizes.bullet = 5
        return theme
    }

    /// On iPhone the name is muted like the time, since the bar's ↗ opens it too.
    private var source: some View {
        QuestionSource(question: question, prominent: wide, identifier: "inbox.source") {
            open(link: question.link(team: inbox.teamId))
        }
    }

    @ViewBuilder private var answers: some View {
        if question.choices != nil {
            QuestionOptions(form: $form, typed: question.typed, onSubmit: answer, footer: wide) { setAside }
            if dismissing, wide || instant { reasonField.padding(.top, 10) }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if let part = question.secretPart {
                    // Saved in the conversation that asked; the listing then drops the question.
                    AskedSecretCard(question: question, part: part, teamId: inbox.teamId) { Task { await inbox.refresh() } }
                } else if question.connectable {
                    QuestionConnect(questions: inbox, question: question, height: wide ? 40 : 50, size: wide ? 15 : 16, fill: !wide)
                } else if question.signsInOnDesktop {
                    QuestionDesktopSignIn()
                }
                FlowLayout(spacing: 8) { setAside }.padding(.top, 12)
                if dismissing { reasonField.padding(.top, 10) }
            }
        }
    }

    /// Snooze, a menu of its times, and Dismiss, which asks for the reason first: the same pill as the options.
    private var setAside: some View {
        // Side by side, wrapping as one, so the two stay a pair.
        HStack(spacing: 8) {
            Menu {
                ForEach(Snooze.times(from: .now), id: \.self) { time in
                    Button(time.label) { Task { await inbox.snooze(question, until: time.until) } }
                }
            } label: {
                QuestionPillLabel(title: String(localized: "Snooze"))
            }
            .buttonStyle(.plain)
            QuestionPill(title: String(localized: "Dismiss"), on: dismissing) {
                dismissing.toggle()
                focused = dismissing
            }
        }
    }

    private var reasonField: some View {
        AnswerField(words: $reason, focused: $focused, prompt: "Reason (optional)",
                    sendLabel: "Dismiss question", optional: true) {
            focused = false
            Task { await inbox.dismiss(question, reason: Snooze.reason(reason)) }
        }
        .padding(.horizontal, wide ? 0 : -4)
        // As Desktop's field, it takes no more than the server keeps.
        .onChange(of: reason) { _, text in
            if text.count > Snooze.reasonLimit { reason = String(text.prefix(Snooze.reasonLimit)) }
        }
    }

    private func answer(_ answer: DecisionAnswer) {
        focused = false
        Task { await inbox.answer(question, with: answer, inInbox: true) }
    }

    /// Nuphos pages open in the app, as a conversation's links do; anything else leaves.
    private func open(link url: URL) {
        if !PushNotifications.shared.open(url) { openURL(url) }
    }
}

/// An action as a capsule, as a connect question's: dark when `primary` (or `tint`), light otherwise.
struct InboxOption: View {
    let title: String
    let primary: Bool
    let height: CGFloat
    let size: CGFloat
    var fill = false
    var tint: Color? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: size, weight: .semibold))
                .lineLimit(1)
                .foregroundStyle(primary ? Theme.chatCanvas : Theme.heading)
                .padding(.horizontal, 20)
                .frame(maxWidth: fill ? .infinity : nil, minHeight: height)
                .background(primary ? tint ?? Theme.heading : Theme.control, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// Who asked: the source's icon and name, which opens it, then when it asked. `prominent`, the
/// name is dark with its own ↗.
struct QuestionSource: View {
    let question: BotQuestion
    let prominent: Bool
    let identifier: String
    let open: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            Button(action: open) {
                HStack(spacing: 6) {
                    AgentAvatar(agentId: question.sessionId, runtime: question.runtime, size: 16, showBadge: false)
                    Text(question.title).lineLimit(1)
                        .fontWeight(prominent ? .medium : .regular)
                        .foregroundStyle(prominent ? Theme.heading : Theme.muted)
                    if prominent {
                        LucideIcon("arrow-up-right").font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Theme.heading)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(identifier)
            if let asked = question.askedDate {
                Text("·")
                Text(HistoryTime.format(asked)).lineLimit(1)
            }
        }
        .font(.system(size: 13))
        .foregroundStyle(Theme.muted)
    }
}

/// The answer in words, with its send button; or, `optional`, words that may be left out, such as
/// a dismissal's reason. Without `arrow`, Return alone sends, as a form's footer does.
struct AnswerField: View {
    @Binding var words: String
    var focused: FocusState<Bool>.Binding
    var prompt: LocalizedStringKey = "Your answer"
    var sendLabel: LocalizedStringKey = "Send answer"
    var optional = false
    var arrow = true
    let send: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            // One line, so the return key sends: a vertical field takes it as a new line.
            TextField(prompt, text: $words)
                .font(.system(size: 16))
                .focused(focused)
                .onSubmit(send)
                .padding(.horizontal, 16)
                .padding(.vertical, 11)
                .frame(minHeight: 44)
                .background(Theme.chatCanvas, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(Theme.faint, lineWidth: 1))
            if arrow { Button(action: send) {
                LucideIcon("arrow-up")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Theme.chatCanvas)
                    .frame(width: 44, height: 44)
                    .background(Theme.heading, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(sendLabel)
            .disabled(!optional && words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) }
        }
    }
}
