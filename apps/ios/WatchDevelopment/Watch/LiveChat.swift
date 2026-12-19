import SwiftUI
import WatchKit
import WatchConnectivity

@MainActor
enum WristTransport {
    private final class Once {
        var pending: CheckedContinuation<LiveReply.Value, Never>?
        var deadline: Task<Void, Never>?
        func finish(_ value: LiveReply.Value) {
            deadline?.cancel()
            pending?.resume(returning: value)
            pending = nil
        }
    }

    static func call(_ action: LiveQuery.Action) async -> LiveReply.Value {
        let query = LiveQuery(action)
        guard WCSession.isSupported(), WCSession.default.activationState == .activated,
              WCSession.default.isCompanionAppInstalled,
              let data = try? JSONEncoder().encode(query), data.count <= 32768 else { return .failure(.offline) }
        let failure: LiveProblem
        switch action {
        case .send: failure = .delivery
        case .answer: failure = .uncertain
        default: failure = .offline
        }
        let single = Once()
        return await withCheckedContinuation { pending in
            single.pending = pending
            single.deadline = Task { @MainActor in
                do { try await Task.sleep(for: .seconds(25)) } catch { return }
                single.finish(.failure(failure))
            }
            WCSession.default.sendMessageData(data) { answer in
                let reply = try? JSONDecoder().decode(LiveReply.self, from: answer)
                Task { @MainActor in
                    guard let reply, reply.nonce == query.nonce else { single.finish(.failure(failure)); return }
                    single.finish(reply.result)
                }
            } errorHandler: { _ in
                Task { @MainActor in single.finish(.failure(failure)) }
            }
        }
    }
}

struct LiveChat: View {
    @ObservedObject var link: PhoneLink
    let target: LiveTarget
    let active: Bool
    @Binding var open: Bool
    @State private var page = LivePage(items: [], more: false)
    @State private var draft: Draft?
    @State private var sending = false
    @State private var loaded = false
    @State private var reading: UUID?
    @State private var writable = false
    @State private var problem: LiveProblem?
    @State private var draftWarning: String?
    @State private var awaiting: String?
    @State private var focusEnd = 0
    @State private var readPosition: String?
    @StateObject private var questions = QuestionState()
    @State private var guide: WristPost?
    @State private var questionTrigger = 0
    @State private var jumpToQuestions = false
    @State private var atEnd = true
    @State private var newReplies = false
    private struct Draft: Identifiable {
        let id = UUID()
        let text: String
    }
    private var current: Bool { link.live?.id == target.id }
    private var visible: Bool { active && open && current }
    private var allowSend: Bool { current && loaded && writable && target.writable }
    private var errorText: String? { draftWarning ?? problem?.text }

    private var checkingQuestions: Bool {
        !target.isGroup && visible && allowSend && !sending && draft == nil && problem == nil && guide == nil &&
        !questions.sending
    }

    var body: some View {
        Group {
            if open {
                ZStack {
                    let covered = guide != nil
                    conversation.opacity(covered ? 0 : 1)
                        .allowsHitTesting(!covered).accessibilityHidden(covered)
                    if let guide, let hint = guide.hint, active {
                        let path = hint == .inbox ? String(localized: "Inbox") : String(localized: "Bot")
                        let time = guide.time?.formatted(date: .numeric, time: .shortened)
                        PhoneGuide(title: hint.label, place: WatchAppName.display + " → " + path + " → " + target.name,
                                   detail: time.map { String(localized: "See the content from \($0) on your iPhone.") } ?? String(localized: "See the original on your iPhone.")) {
                            self.guide = nil
                        }
                    }
                }
            }
            else { Color.clear.frame(width: 0, height: 0).allowsHitTesting(false) }
        }
        .privacySensitive()
        .task(id: visible) {
            guard visible else { return }
            await refresh()
            // Only while the chat is on screen. Never enqueue a background send.
            while !Task.isCancelled && visible {
                do { try await Task.sleep(for: .seconds(awaiting == nil ? 12 : 5)) } catch { return }
                if checkingQuestions || (visible && (!writable || target.isGroup) && guide == nil && !sending && draft == nil && problem == nil) { await refresh() }
            }
        }
        .task(id: checkingQuestions ? questionTrigger : -1) {
            guard checkingQuestions else { return }
            while !Task.isCancelled && checkingQuestions {
                await questions.refresh(target, link: link)
                do { try await Task.sleep(for: .seconds(20)) } catch { return }
            }
        }
        .onChange(of: questions.batch?.cards.map(\.id)) { previous, current in
            guard visible, let first = current?.first else { return }
            if previous?.first != first && (atEnd || questions.done || previous?.isEmpty != false) {
                readPosition = first
            } else if previous != current {
                jumpToQuestions = true
            }
        }
        .onChange(of: questions.done) { _, done in
            if done && questions.batch?.cards.isEmpty == true { focusEnd += 1 }
        }
        .onChange(of: active) { _, isActive in
            if !isActive { guide = nil }
        }
    }

    private var conversation: some View {
        WristScreen(title: active ? target.name : "Nuphos",
                    back: { open = false }, backDisabled: sending || questions.sending) {
            VStack(spacing: 3) {
                if active {
                    messages.clipped().contentShape(Rectangle())
                        .overlay {
                            if !loaded && reading != nil {
                                WristProgress().accessibilityLabel("Loading chat")
                            }
                        }
                } else {
                    Color.black.frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                if active && !barScrolls { controls.disabled(questions.sending) }
            }
            .padding(.horizontal, 4).padding(.bottom, 3)
        }
    }

    /// While a choice card waits, the bar scrolls under it instead of pinning below it, so the
    /// options get the whole screen on a 40 mm watch.
    private var barScrolls: Bool {
        active && ChatBar.scrolls(withChoices: !target.isGroup && allowSend && draft == nil && !sending && problem == nil
                                  && questions.batch?.cards.isEmpty == false)
    }

    private var messages: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    if page.more, let before = page.items.first?.id {
                        Button { Task { await refresh(before: before) } } label: {
                            Image(systemName: "chevron.up").frame(maxWidth: .infinity, minHeight: 30)
                        }.accessibilityLabel("Earlier messages").disabled(reading != nil || sending)
                    }
                    if page.items.isEmpty && loaded && draft == nil && problem == nil && questions.batch?.first == nil {
                        Text("No text messages yet").font(.footnote).foregroundStyle(Ink.secondary)
                    }
                    ForEach(page.items) { item in
                        VStack(alignment: .leading, spacing: 3) {
                            if target.isGroup, let name = item.senderName {
                                Text(verbatim: name).font(.caption.weight(.medium))
                                    .foregroundStyle(Ink.secondary).lineLimit(2)
                            }
                            if !item.text.isEmpty { bubble(item.text, mine: item.mine) }
                            if let hint = item.hint {
                                Button { guide = item } label: {
                                    Label(String(localized: "\(hint.label) · iPhone"), systemImage: "iphone")
                                        .font(.footnote.weight(.medium)).labelStyle(.titleAndIcon)
                                        .frame(maxWidth: .infinity, minHeight: 36)
                                        .background(Ink.sunken, in: RoundedRectangle(cornerRadius: 11))
                                }.accessibilityHint("View on iPhone")
                            }
                        }.id(item.id)
                    }
                    if !target.isGroup && allowSend && draft == nil && !sending && problem == nil {
                        if questions.batch == nil && questions.busy && page.items.contains(where: { $0.requestsChoices == true }) {
                            WristProgress().frame(maxWidth: .infinity).accessibilityLabel("Loading choices")
                        }
                        choiceRow
                    }
                    if barScrolls { controls.disabled(questions.sending) }
                    if let draft { DraftPreview(recipient: (target.isGroup ? String(localized: "Group · \(target.name)") : target.name), text: draft.text) }
                    if awaiting != nil && problem == nil && draft == nil {
                        Label("Sent", systemImage: "checkmark").font(.caption2).foregroundStyle(Ink.secondary)
                    }
                    if let errorText {
                        Text(verbatim: errorText).font(.footnote).fixedSize(horizontal: false, vertical: true)
                            .foregroundStyle(Ink.needsYou)
                    }
                }.padding(.horizontal, 3).padding(.vertical, 6)
                Color.clear.frame(height: 1).id("end.of.thread")
            }
            .defaultScrollAnchor(.bottom)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.visibleRect.maxY >= geometry.contentSize.height - 10
            } action: { _, end in
                atEnd = end
                if end { newReplies = false }
            }
            .overlay(alignment: .bottomTrailing) {
                if jumpToQuestions, let id = questions.batch?.first?.id, checkingQuestions {
                    Button { readPosition = id; jumpToQuestions = false } label: {
                        Image(systemName: "checklist").frame(width: 32, height: 32)
                            .background(Ink.needsYou, in: Circle()).foregroundStyle(Ink.canvas)
                    }.accessibilityLabel("Go to unanswered question")
                } else if newReplies {
                    Button { focusEnd += 1 } label: {
                        Image(systemName: "arrow.down").frame(width: 32, height: 32)
                            .background(Ink.sunken, in: Circle())
                    }.accessibilityLabel("Go to new reply")
                }
            }
            .onChange(of: focusEnd) { _, _ in
                reader.scrollTo("end.of.thread", anchor: .bottom)
                newReplies = false
            }
            .onChange(of: readPosition) { _, id in
                if let id { reader.scrollTo(id, anchor: .top); readPosition = nil }
            }
        }
    }

    private func bubble(_ value: String, mine: Bool) -> some View {
        Text(verbatim: value).font(mine ? .callout : .body)
            .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, mine ? 8 : 1).padding(.vertical, mine ? 5 : 1)
            .background(mine ? Ink.sunken : .clear, in: RoundedRectangle(cornerRadius: 11))
            .accessibilityLabel(mine ? String(localized: "Me, \(value)") : "\(target.name), \(value)")
            .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
    }

    @ViewBuilder private var choiceRow: some View {
        if questions.done {
            Label("Answer delivered", systemImage: "checkmark.circle").font(.footnote).foregroundStyle(Ink.running)
        }
        if let batch = questions.batch {
            ForEach(Array(batch.cards.enumerated()), id: \.element.id) { index, card in
                ChoicePanel(card: card, bot: target.name,
                            position: batch.cards.count > 1 ? "\(index+1)/\(batch.cards.count)" : "",
                            active: checkingQuestions, sending: questions.answering == card.id,
                            picks: Binding(get: { questions.picks[card.id] ?? [] },
                                           set: { questions.picks[card.id] = $0 })) { indices in
                    guard checkingQuestions else { return }
                    questions.submit(card, indices: indices, to: target, link: link)
                }.id(card.id)
            }
            if batch.count > batch.cards.count && !questions.sending {
                Text("More questions are waiting. This updates after you send.").font(.caption2).foregroundStyle(Ink.secondary)
            }
        }
        if questions.batch?.onPhone == true || questions.error != nil {
            Button {
                if questions.error != nil && ![.usePhone, .uncertain].contains(questions.error) {
                    Task { await questions.refresh(target, link: link) }
                } else {
                    guide = WristPost(id: "inbox", mine: false, text: "", hint: .inbox)
                }
            } label: {
                let retry = questions.error != nil && ![.usePhone, .uncertain].contains(questions.error)
                Label(questions.error?.text ?? String(localized: "Other questions · iPhone"), systemImage: retry ? "arrow.clockwise" : "iphone")
                    .font(.footnote).labelStyle(.titleAndIcon).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 36).padding(.vertical, 3)
                    .background(Ink.sunken, in: RoundedRectangle(cornerRadius: 11))
            }
        }
    }

    private func symbol(_ name: String, primary: Bool = false) -> some View {
        Image(systemName: name).font(.headline)
            .frame(maxWidth: .infinity, minHeight: 36)
            .foregroundStyle(primary ? Ink.canvas : Ink.text)
            .background(primary ? Ink.text : Ink.sunken, in: Capsule()).contentShape(Rectangle())
    }

    private func compose(_ editing: Bool) -> some View {
        TextFieldLink(prompt: Text(verbatim: target.isGroup ? String(localized: "Send to group · \(target.name)") : String(localized: "To \(target.name)"))) {
            if editing { symbol("pencil") }
            else {
                Label("Message", systemImage: "bubble.left").labelStyle(.titleAndIcon)
                    .font(.body.weight(.medium))
                    .frame(maxWidth: .infinity, minHeight: 36)
                    .foregroundStyle(Ink.canvas).background(Ink.text, in: Capsule())
            }
        } onSubmit: { value in
            guard current, open, !sending, !questions.sending else { return }
            do {
                let text = try clean(value)
                if draft?.text != text { draft = Draft(text: text); problem = nil }
                draftWarning = nil
            } catch let e as WristInputError { draftWarning = e == .empty ? nil : e.text }
            catch { draftWarning = String(localized: "Please type it again.") }
            focusEnd += 1
        }
        .accessibilityLabel(editing ? String(localized: "Type again") : String(localized: "Message"))
    }

    @ViewBuilder private var controls: some View {
        if sending {
            WristProgress().frame(maxWidth: .infinity, minHeight: 36).accessibilityLabel("Sending")
        } else if !loaded && reading != nil {
            Spacer(minLength: 0)
        } else if let draft, allowSend {
            Button { self.draft = nil; draftWarning = nil; problem = nil } label: { symbol("xmark") }
                .accessibilityLabel("Discard draft")
            compose(true)
            if problem == nil {
                WristSendButton(enabled: visible && draftWarning == nil && !sending,
                                recipient: target.name, group: target.isGroup, doubleTap: true) { submit(draft) }
                    .frame(minWidth: target.isGroup ? 61 : 43)
            } else {
                Button { Task { await refresh() } } label: { symbol("arrow.clockwise") }
                    .accessibilityLabel("Check delivery status").disabled(reading != nil)
            }
        } else if problem != nil || !loaded || !allowSend {
            Button { Task { await refresh() } } label: {
                Label(loaded && !writable ? String(localized: "Read-only") : String(localized: "Update"), systemImage: "arrow.clockwise")
                    .font(.footnote).labelStyle(.titleAndIcon)
                    .frame(maxWidth: .infinity, minHeight: 36).background(Ink.sunken, in: Capsule())
            }
        } else { compose(false) }
    }

    private func fail(_ value: LiveProblem) {
        if [.changed, .login, .denied].contains(value) {
            page = LivePage(items: [], more: false)
            draft = nil
            writable = false
            link.invalidate(target.id)
            return
        }
        if value == .readOnly { writable = false; draft = nil }
        problem = value
        focusEnd += 1
    }

    @MainActor private func refresh(before: String? = nil) async {
        guard current, !sending, reading == nil else { return }
        let id = UUID()
        reading = id
        let last = page.items.last?.id
        let query = LiveQuery.Action.read(selection: target.id, before: before,
                                          known: before == nil && loaded && problem == nil ? last : nil)
        let result = await WristTransport.call(query)
        guard reading == id, current else { return }
        reading = nil
        switch result {
        case .history(let next, let canSend):
            let wasLoaded = loaded
            let haveNewCard = next.items.contains { post in
                post.requestsChoices == true && !page.items.contains(where: { $0.id == post.id })
            }
            if wasLoaded && before == nil && haveNewCard { questionTrigger &+= 1 }
            writable = canSend
            loaded = true
            problem = nil
            page.apply(next, before: before)
            if let before { readPosition = before }
            else {
                if let pending = draft, next.items.contains(where: { $0.id == pending.id.uuidString.lowercased() && $0.mine }) {
                    draft = nil
                    draftWarning = nil
                }
                if let message = page.items.last, !message.mine && message.id != last && last != nil && visible {
                    WKInterfaceDevice.current().play(.success)
                }
                if let awaiting, let index = page.items.firstIndex(where: { $0.id == awaiting }),
                   page.items[(index + 1)...].contains(where: { !$0.mine }) { self.awaiting = nil }
                if last != page.items.last?.id {
                    if atEnd || last == nil { focusEnd += 1 } else { newReplies = true }
                }
            }
        case .unchanged(let canSend): writable = canSend; problem = nil
        case .failure(let error): fail(error)
        default: fail(.service)
        }
    }

    private func submit(_ confirmed: Draft) {
        guard visible, allowSend, !sending, problem == nil, draftWarning == nil,
              !questions.sending, guide == nil, draft?.id == confirmed.id else { return }
        reading = nil
        sending = true
        problem = nil
        Task { @MainActor in
            let result = await WristTransport.call(.send(selection: target.id, draft: confirmed.id,
                                                          text: confirmed.text, confirmed: true, group: target.group))
            guard current else { return }
            sending = false
            switch result {
            case .accepted(let id) where id == confirmed.id:
                draft = nil
                let post = WristPost(id: id.uuidString.lowercased(), mine: true, text: confirmed.text)
                if !page.items.contains(where: { $0.id == post.id }) { page.items.append(post) }
                awaiting = post.id
                focusEnd += 1
                if visible { await refresh() }
            case .failure(let error): fail(error)
            default: fail(.delivery)
            }
        }
    }
}
