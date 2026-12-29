import QuickLook
import SwiftUI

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

/// Answers an open question from its card in a Bot's chat, a Task's summary or a link to it:
/// several questions one at a time, then a review that sends them together; a secret, a connection
/// or a computer in its own way. Snooze and Dismiss are in the menu. Closing it sends nothing, and
/// opening it again finds the answers as they were left.
struct QuestionSheet: View {
    let question: BotQuestion
    /// Names the conversation that asked, when that is not the one it opens over.
    let showsSource: Bool
    let teamId: String
    let questions: OpenQuestions
    /// Opens the conversation that asked.
    let onOpen: () -> Void
    let onAnswer: (DecisionAnswer) -> Void
    let onDismiss: () -> Void
    /// A tapped link in the background. Absent, the system opens it.
    var onLink: ((URL) -> Void)?

    private let dismissWithReason: ((String?) -> Void)?
    private let progress: String?
    private let skip: (() -> Void)?
    @State private var asksReason = false
    @State private var reason = ""
    @State private var draft: QuestionDraft
    @State private var backgroundOpen = false
    @State private var attachmentsOpen = false
    /// The sheet is at full height: something is being typed or read.
    @State private var tall = false
    @State private var height: CGFloat = 480
    @FocusState private var typing: Bool
    @Environment(\.dismiss) private var close
    @Environment(\.openURL) private var openURL

    init(question: BotQuestion, showsSource: Bool, teamId: String, questions: OpenQuestions,
         onOpen: @escaping () -> Void, onAnswer: @escaping (DecisionAnswer) -> Void,
         onDismiss: @escaping () -> Void, onLink: ((URL) -> Void)? = nil,
         dismissWithReason: ((String?) -> Void)? = nil,
         progress: String? = nil, skip: (() -> Void)? = nil) {
        self.question = question
        self.showsSource = showsSource
        self.teamId = teamId
        self.questions = questions
        self.onOpen = onOpen
        self.onAnswer = onAnswer
        self.onDismiss = onDismiss
        self.onLink = onLink
        self.dismissWithReason = dismissWithReason
        self.progress = progress
        self.skip = skip
        _draft = State(initialValue: questions.drafts[question.id] ?? QuestionDraft(question))
    }

    var body: some View {
        NavigationStack {
            page
                .background(Theme.chatCanvas)
                .safeAreaInset(edge: .top, spacing: 0) {
                    if skip != nil && question.kind != .connection { failure }
                }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar(.visible, for: .navigationBar)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button { close() } label: { LucideIcon("x") }
                            .accessibilityLabel("Close question")
                    }
                    if let progress {
                        ToolbarItem(placement: .principal) {
                            VStack(spacing: 1) {
                                Text(title).font(.headline)
                                Text(progress).font(.caption).foregroundStyle(Theme.muted)
                            }
                            .lineLimit(1)
                        }
                    }
                    ToolbarItem(placement: .primaryAction) { menu }
                }
        }
        .environment(\.skipInboxCard, progress == nil ? nil : skip)
        .environment(\.questionSheetHeight) { new in
            if abs(new - height) > 1 { height = new }
        }
        .modifier(QuestionDetents(height: height, tall: $tall))
        .onChange(of: typing) { _, typing in fit(typing: typing) }
        .onChange(of: draft) { _, draft in questions.drafts[question.id] = draft }
        .task { await questions.loadAttachments(question) }
        .alert("Dismiss", isPresented: $asksReason) {
            TextField("Reason (optional)", text: $reason)
            Button("Cancel", role: .cancel) {}
            Button("Dismiss", role: .destructive) {
                dismissWithReason?(Snooze.reason(String(reason.prefix(Snooze.reasonLimit))))
            }
        }
        .accessibilityIdentifier("question.sheet")
    }

    private var title: String {
        switch question.kind {
        case .questions(let count):
            if draft.reviewing { String(localized: "Review") }
            else if count > 1 { String(localized: "\(draft.step + 1) of \(count)") }
            else { String(localized: "Question") }
        case .secret: String(localized: "Secret")
        case .connection: String(localized: "Connect account")
        case .computer: String(localized: "Computer")
        }
    }

    // In a round, Skip in the footer never submits. Keep the server's separate
    // computer reply out of that row, preserving the exact option sent to the Bot.
    private var computerSkip: String? {
        guard progress != nil, question.kind == .computer else { return nil }
        return question.request.options?.first { $0.trimmingCharacters(in: .whitespaces).lowercased() == "skip" }
    }

    private var menu: some View {
        Menu {
            if let computerSkip {
                Button("Skip sign-in and reply to Bot") { answer(computerSkip) }
                    .accessibilityIdentifier("inbox.skipSignIn")
                Divider()
            }
            if question.request.isSnoozed(at: .now) {
                Button { snooze(nil) } label: { Label("Unsnooze", image: "lucide-clock") }
            } else {
                Menu {
                    ForEach(Snooze.times(from: .now), id: \.self) { time in
                        Button(time.label) { snooze(time.until) }
                    }
                } label: {
                    Label("Snooze", image: "lucide-clock")
                }
            }
            Button {
                if dismissWithReason != nil { asksReason = true }
                else {
                    onDismiss()
                    close()
                }
            } label: {
                Label("Dismiss", image: "lucide-x")
            }
        } label: {
            Label("More", image: "lucide-ellipsis")
        }
        .accessibilityIdentifier("question.more")
    }

    private func snooze(_ until: Date?) {
        Task { await questions.snooze(question, until: until) }
        if skip == nil { close() }
    }

    @ViewBuilder private var page: some View {
        switch question.kind {
        case .questions:
            if draft.reviewing { review } else { ask(draft.step) }
        case .secret:
            if let part = question.secretPart {
                AskedSecretCard(question: question, part: part, teamId: teamId, onSaved: saved, sheetHeader: AnyView(header))
            }
        case .connection:
            connection
        case .computer:
            computer
        }
    }

    // MARK: - Questions

    private func ask(_ index: Int) -> some View {
        let asked = draft.form.questions[index]
        return QuestionSheetPage {
            VStack(alignment: .leading, spacing: 0) {
                if draft.form.questions.count == 1 {
                    header
                } else {
                    source
                    heading(asked.asked.title, context(asked.asked.context, of: asked))
                }
                options(index).padding(.top, 14)
                // What the agent attached is about all of its questions, so it is read with the first.
                if index == 0, !typing { details.padding(.top, 6) }
            }
        } action: {
            Button(draft.sends ? String(localized: "Send") : nextLabel(index)) { forward() }
                .buttonStyle(QuestionButtonStyle())
                .disabled(!draft.form.answered(index))
                .accessibilityIdentifier(draft.sends ? "question.send" : "question.next")
        }
        .id(index)
    }

    private func nextLabel(_ index: Int) -> String {
        let picked = draft.form.picked[index].count
        return draft.form.questions[index].multiSelect == true && picked > 0
            ? String(localized: "Next · \(picked) selected") : String(localized: "Next")
    }

    private func options(_ index: Int) -> some View {
        let multi = draft.form.questions[index].multiSelect == true
        let options = draft.form.questions[index].readOptions
        return VStack(spacing: 8) {
            ForEach(options, id: \.self) { option in
                QuestionOptionRow(option: option, multi: multi, on: draft.form.picked[index].contains(option)) {
                    draft.form.choose(option, at: index)
                    typing = false
                }
            }
            if question.typed {
                QuestionOtherRow(words: $draft.form.words[index], open: draft.form.other[index],
                                 // Focused only when "Other…" opened it, not where words are the only answer.
                                 focus: !options.isEmpty, focused: $typing, sends: draft.sends) {
                    if !draft.form.other[index] { draft.form.pickOther(at: index) }
                } submit: {
                    if draft.form.answered(index) { forward() }
                }
            }
        }
    }

    private func forward() {
        typing = false
        if draft.sends { send() } else { draft.advance() }
    }

    private func send() {
        guard draft.form.left == 0 else { return }
        onAnswer(draft.form.answer)
        if skip == nil { close() }
    }

    private var review: some View {
        QuestionSheetPage {
            VStack(alignment: .leading, spacing: 0) {
                heading(String(localized: "Send these answers?"), nil)
                VStack(spacing: 8) {
                    ForEach(draft.form.questions.indices, id: \.self) { index in
                        Button { draft.edit(index) } label: {
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(draft.form.questions[index].asked.title)
                                        .font(.system(size: 13)).foregroundStyle(Theme.muted)
                                    Text(draft.form.shown(index))
                                        .font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.heading)
                                }
                                .multilineTextAlignment(.leading)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                LucideIcon("chevron-right", size: 14).foregroundStyle(Theme.muted)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 9)
                            .frame(minHeight: 60)
                            .modifier(QuestionRowSurface())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Changes this answer")
                        .accessibilityIdentifier("question.review.\(index)")
                    }
                }
                .padding(.top, 12)
            }
        } action: {
            Button("Send \(draft.form.questions.count) answers", action: send)
                .buttonStyle(QuestionButtonStyle())
                .disabled(draft.form.left > 0)
                .accessibilityIdentifier("question.send")
        }
        .id("review")
    }

    // MARK: - Heading

    /// Who asked, the question and what it adds in a line: every kind but one of several questions.
    private var header: some View {
        let asked = AgentConversation.DecisionQuestion(question: question.request.question).asked
        return VStack(alignment: .leading, spacing: 0) {
            source
            heading(asked.title, context(asked.context ?? question.conclusion, of: draft.form.questions.first))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var source: some View {
        if showsSource {
            QuestionOrigin(question: question, identifier: "question.source") {
                close()
                onOpen()
            }
        }
    }

    private func context(_ text: String?, of asked: AgentConversation.DecisionQuestion?) -> String? {
        guard asked?.multiSelect == true else { return text }
        return [String(localized: "Choose any."), text].compactMap { $0 }.joined(separator: " ")
    }

    private func heading(_ title: String, _ context: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.system(size: 20, weight: .bold))
                .foregroundStyle(Theme.heading)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("question.title")
            if let context {
                Text(context)
                    .font(.system(size: 14)).lineSpacing(3)
                    .foregroundStyle(Theme.body)
                    .accessibilityIdentifier("question.context")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Background and attachments

    /// What the agent wrote, when the heading does not already say all of it.
    private var background: String? {
        let said = draft.form.questions.count > 1
            || AgentConversation.DecisionQuestion(question: question.request.question).asked.context != nil
        return said ? question.ownBody : question.background
    }

    @ViewBuilder private var details: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let background {
                QuestionDisclosure(title: String(localized: "Background"), open: opening($backgroundOpen)) {
                    AssistantMarkdown(text: background, theme: InboxQuestionView.bodyTheme, onLink: { onLink?($0) ?? openURL($0) },
                                      resolveTransfer: questions.transferGroup)
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .accessibilityIdentifier("question.background")
                }
            }
            if let label = questions.attachmentsLabel(question, separator: " · ") {
                QuestionDisclosure(title: label, open: opening($attachmentsOpen)) {
                    QuestionAttachments(question: question, questions: questions)
                }
            }
        }
    }

    /// Opening either one takes the sheet to full height; closing both lets it back down.
    private func opening(_ open: Binding<Bool>) -> Binding<Bool> {
        Binding(get: { open.wrappedValue }, set: { open.wrappedValue = $0; fit(typing: typing) })
    }

    private func fit(typing: Bool) {
        withAnimation { tall = typing || backgroundOpen || attachmentsOpen }
    }

    // MARK: - Secret, connection, computer

    private func saved() {
        let subject = question.request.site ?? question.request.secretName ?? ""
        let note = question.request.forConnector == true
            ? String(localized: "\(subject) sealed for the connector.") : String(localized: "\(subject) saved on the task's runtime.")
        Task { await questions.saved(question, note: note) }
        if skip == nil { close() }
    }

    private var connection: some View {
        QuestionSheetPage {
            VStack(alignment: .leading, spacing: 0) {
                header
                ForEach(connectors, id: \.self) { key in
                    connector(key).padding(.top, key == connectors.first ? 14 : 8)
                }
                if question.signsInOnDesktop { QuestionDesktopSignIn().padding(.top, 14) }
                failure.padding(.top, 12)
                details.padding(.top, 6)
            }
        } action: {
            if !question.signsInOnDesktop {
                QuestionConnect(questions: questions, question: question, height: 50, size: 16, inSheet: true)
                    .accessibilityIdentifier("question.connect")
            }
        }
    }

    /// The services asked for, by the key the Connectors page lists them under.
    private var connectors: [String] {
        question.signsInOnDesktop ? [] : question.personalCredentials ?? question.request.providers ?? []
    }

    private func connector(_ key: String) -> some View {
        let tool = OnboardingConnectors.tool(key)
        let name = tool?.title ?? key
        return HStack(spacing: 12) {
            Group {
                if let logo = tool?.logo {
                    Image(logo).resizable().scaledToFit().frame(width: 20, height: 20)
                } else {
                    Text(name.prefix(2).uppercased()).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.heading)
                }
            }
            .frame(width: 36, height: 36)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(question.personalCredentials == nil ? name : String(localized: "\(name) · Personal"))
                    .font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.heading)
                Text("Added to this task only").font(.system(size: 13)).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .modifier(QuestionRowSurface())
        .accessibilityElement(children: .combine)
    }

    /// Why the last try failed, where the sheet stays open after one: a connection.
    @ViewBuilder private var failure: some View {
        if let failure = questions.failures[question.id] {
            Label(failure, systemImage: "exclamationmark.circle")
                .font(Theme.Text.caption)
                .foregroundStyle(.red)
                .accessibilityIdentifier("question.failure")
        }
    }

    @ViewBuilder private var computer: some View {
        if let desktop = question.request.desktop {
            let options = (draft.form.questions.first?.readOptions ?? []).filter { $0 != computerSkip }
            let words = draft.form.other.first == true
            ComputerPreview(teamId: teamId, sessionId: question.sessionId, desktop: desktop, done: {
                answer(question.request.options?.first ?? "I'm done")
            }, sheet: .init(
                header: AnyView(header),
                footer: AnyView(VStack(alignment: .leading, spacing: 0) {
                    if question.typed, !draft.form.questions.isEmpty {
                        QuestionOtherRow(words: $draft.form.words[0], open: words, focus: true, focused: $typing, sends: true) {
                            if !draft.form.other[0] { draft.form.pickOther(at: 0) }
                        } submit: { send() }
                    }
                    details.padding(.top, 6)
                }),
                // Words in place of the options: they are sent, and the computer is left alone.
                answer: words ? AnyView(
                    Button("Send", action: send)
                        .buttonStyle(QuestionButtonStyle())
                        .disabled(draft.form.left > 0)
                        .accessibilityIdentifier("question.send")) : nil,
                options: AnyView(HStack(spacing: 8) {
                    // "I'm done" comes first in the request, and sits last here, where the thumb is.
                    ForEach(options.reversed(), id: \.self) { option in
                        Button(option) { answer(option) }
                            .buttonStyle(QuestionButtonStyle(primary: progress != nil && options.count == 1,
                                                             height: progress == nil ? 44 : 50))
                    }
                })))
        }
    }

    private func answer(_ choice: String) {
        onAnswer(DecisionAnswer(choices: [choice]))
        if skip == nil { close() }
    }
}

// MARK: - Layout

extension EnvironmentValues {
    /// Tells the sheet how tall its page is, bar and button included.
    @Entry var skipInboxCard: (() -> Void)?
    @Entry var questionSheetHeight: ((CGFloat) -> Void)?
}

/// One page of a question's sheet: what it asks, scrolling when it must, and its button pinned below.
struct QuestionSheetPage<Content: View, Action: View>: View {
    @ViewBuilder let content: () -> Content
    @ViewBuilder let action: () -> Action
    @Environment(\.questionSheetHeight) private var report
    @Environment(\.skipInboxCard) private var skip
    @State private var bar: CGFloat = 0
    @State private var below: CGFloat = 10
    @State private var asked: CGFloat = 0

    var body: some View {
        ScrollView {
            content()
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 28)
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { asked = $0; report?(asked + bar) }
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack(alignment: .top, spacing: 10) {
                if let skip {
                    Button("Skip", action: skip)
                        .buttonStyle(QuestionButtonStyle(primary: false))
                        .frame(width: 96)
                        .accessibilityIdentifier("inbox.skip")
                }
                action()
            }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, below)
                .frame(maxWidth: .infinity)
                .background(Theme.chatCanvas)
        }
        // The navigation bar and the button, both safe area to what scrolls.
        .onGeometryChange(for: EdgeInsets.self) { $0.safeAreaInsets } action: { insets in
            // Over the home indicator the button sits a little into its room; over a keyboard, above it.
            below = (1...40).contains(insets.bottom) ? 22 - insets.bottom : 10
            bar = insets.top + 82
            report?(asked + bar)
        }
    }
}

/// The sheet's height: what it shows, or all of the screen while `tall`. No grabber: × closes it.
private struct QuestionDetents: ViewModifier {
    let height: CGFloat
    @Binding var tall: Bool

    func body(content: Content) -> some View {
        content
            .presentationDetents([.height(height), .large], selection: Binding(
                get: { tall ? .large : .height(height) }, set: { tall = $0 == .large }))
            .presentationDragIndicator(.hidden)
            .presentationBackground(Theme.chatCanvas)
    }
}

/// A question's one button, in the chat and pinned in its sheet: as wide as it can be.
struct QuestionButtonStyle: ButtonStyle {
    var primary = true
    var height: CGFloat = 50
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous)
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(!enabled ? Theme.muted : primary ? Theme.surface : Theme.heading)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: height)
            .background(!enabled ? Theme.sunken : primary ? Theme.heading : Theme.raised, in: shape)
            .overlay(shape.strokeBorder(enabled && primary ? .clear : Theme.hairline, lineWidth: 1))
            .contentShape(shape)
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// The surface of a sheet's rows; `on`, a heavier ring marks the picked one.
private struct QuestionRowSurface: ViewModifier {
    var on = false

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        content
            .background(Theme.raised, in: shape)
            .overlay(shape.strokeBorder(on ? Theme.heading : Theme.hairline, lineWidth: on ? 1.5 : 1))
            .contentShape(shape)
    }
}

// MARK: - Rows

/// The conversation that asked and when; opens it.
struct QuestionOrigin: View {
    let question: BotQuestion
    let identifier: String
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 6) {
                LucideIcon("file-text", size: 14)
                HStack(spacing: 4) {
                    Text(question.title).fontWeight(.semibold).foregroundStyle(Theme.body).lineLimit(1)
                    if let asked = question.askedDate {
                        Text(verbatim: "· \(HistoryTime.ago(asked))").lineLimit(1).layoutPriority(1)
                    }
                }
                LucideIcon("chevron-right", size: 12)
            }
            .font(.system(size: 13))
            .foregroundStyle(Theme.muted)
            .padding(.bottom, 8)
            // Its own words are 18pt tall: the room around them is part of the button.
            .contentShape(Rectangle().inset(by: -8))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }
}

private struct QuestionOptionRow: View {
    let option: String
    let multi: Bool
    let on: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                if multi {
                    let box = RoundedRectangle(cornerRadius: 6, style: .continuous)
                    ZStack {
                        if on {
                            box.fill(Theme.heading)
                            LucideIcon("check", size: 14).foregroundStyle(Theme.surface)
                        } else {
                            box.strokeBorder(Theme.muted, lineWidth: 1.5)
                        }
                    }
                    .frame(width: 22, height: 22)
                }
                Text(option)
                    .font(.system(size: 16, weight: on ? .semibold : .regular))
                    .foregroundStyle(Theme.heading)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if on, !multi { LucideIcon("check", size: 18).foregroundStyle(Theme.heading) }
            }
            .padding(EdgeInsets(top: 8, leading: 14, bottom: 8, trailing: 12))
            .frame(minHeight: 52)
            .modifier(QuestionRowSurface(on: on))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(option)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// "Other…", which becomes the field its answer is typed in.
private struct QuestionOtherRow: View {
    @Binding var words: String
    let open: Bool
    let focus: Bool
    var focused: FocusState<Bool>.Binding
    let sends: Bool
    let pick: () -> Void
    let submit: () -> Void

    var body: some View {
        if open {
            // One line, so the return key goes on: a vertical field takes it as a new line.
            TextField("Your answer", text: $words)
                .font(.system(size: 16))
                .foregroundStyle(Theme.heading)
                .focused(focused)
                .submitLabel(sends ? .send : .next)
                .onSubmit(submit)
                .padding(.horizontal, 15)
                .frame(minHeight: 52)
                .modifier(QuestionRowSurface(on: true))
                .onTapGesture { focused.wrappedValue = true }
                .onAppear { if focus, words.isEmpty { focused.wrappedValue = true } }
                .accessibilityIdentifier("question.other")
        } else {
            Button(action: pick) {
                HStack(spacing: 10) {
                    LucideIcon("pencil", size: 14).foregroundStyle(Theme.body)
                    Text("Other…").font(.system(size: 16)).foregroundStyle(Theme.heading)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 52)
                .modifier(QuestionRowSurface())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("question.other")
        }
    }
}

private struct QuestionDisclosure<Content: View>: View {
    let title: String
    @Binding var open: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { open.toggle() } label: {
                HStack {
                    Text(title).font(.system(size: 15, weight: open ? .semibold : .medium))
                    Spacer()
                    LucideIcon(open ? "chevron-up" : "chevron-down", size: 16)
                }
                .foregroundStyle(open ? Theme.heading : Theme.body)
                .padding(.horizontal, 2)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? Text("Expanded") : Text("Collapsed"))
            if open { content().padding(.bottom, 6) }
        }
    }
}

/// The files a question attaches, two at first; a tap previews one.
private struct QuestionAttachments: View {
    let question: BotQuestion
    let questions: OpenQuestions
    @State private var all = false
    @State private var unread = false
    @State private var opening: String?
    @State private var failed = false
    @State private var preview: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let files = questions.attachments[question.id] {
                ForEach(all ? files : Array(files.prefix(2))) { file in row(file) }
                if !all, files.count > 2 {
                    Button("Show \(files.count - 2) more") { all = true }
                        .buttonStyle(.plain)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.body)
                        .frame(minHeight: 40)
                }
                if failed { HintRow(text: String(localized: "Couldn't open the file. Try again."), isError: true) }
            } else if unread {
                HintRow(text: String(localized: "File expired — no longer available."), isError: false)
            } else {
                ProgressView().frame(minHeight: 44)
            }
        }
        .task {
            await questions.loadAttachments(question)
            unread = questions.attachments[question.id] == nil
        }
        .quickLookPreview($preview)
    }

    private func row(_ file: TransferDownloadGroup.File) -> some View {
        Button { open(file) } label: {
            HStack(spacing: 10) {
                LucideIcon("file", size: 16)
                Text(file.fileName).font(.system(size: 15)).foregroundStyle(Theme.heading).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if let size = file.size {
                    Text(size.formatted(.byteCount(style: .file))).font(.system(size: 13)).foregroundStyle(Theme.muted)
                }
                if opening == file.id { ProgressView().controlSize(.small) } else {
                    LucideIcon("chevron-right", size: 14).foregroundStyle(Theme.muted)
                }
            }
            .foregroundStyle(Theme.body)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(opening != nil)
        .accessibilityIdentifier("question.attachment")
    }

    private func open(_ file: TransferDownloadGroup.File) {
        opening = file.id
        failed = false
        Task {
            defer { opening = nil }
            do {
                // Read again for fresh links: the first ones last minutes.
                preview = try await TransferFiles.localCopies(of: [file], tapped: file) {
                    var files: [TransferDownloadGroup.File] = []
                    for group in question.request.files ?? [] { files += try await questions.transferGroup(group).readyFiles }
                    return files
                }[file.id]
            } catch { failed = true }
        }
    }
}
