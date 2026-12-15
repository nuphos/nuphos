import SwiftUI
#if os(watchOS)
import WatchKit
#endif

// Inbox for the watch (nuphos/nuphos#7000). Plain views that take
// data and closures, so the panel tests can drive them without a phone.

private struct SourceFace: View {
    let name: String
    let avatar: String?
    var size: CGFloat = 18

    var body: some View {
        Group {
            if let avatar, LiveTarget.bundled.contains(avatar) {
                Image("bot-avatar-" + avatar).resizable().scaledToFill()
            } else {
                Text(verbatim: String(name.prefix(1))).font(.system(size: size * 0.55, weight: .semibold))
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Ink.sunken)
            }
        }
        .frame(width: size, height: size).clipShape(Circle()).accessibilityHidden(true)
    }
}

struct InboxList: View {
    let snapshot: InboxSnapshot?
    let problem: LiveProblem?
    let busy: Bool
    let open: (InboxItem) -> Void
    let refresh: () -> Void

    private struct Group: Identifiable {
        let id: Int
        let name: String
        let avatar: String?
        var items: [(index: Int, item: InboxItem)]
    }

    private var groups: [Group] {
        var result: [Group] = []
        for (index, item) in (snapshot?.items ?? []).enumerated() {
            if let last = result.last, last.name == item.source, last.avatar == item.avatar {
                result[result.count - 1].items.append((index, item))
            } else {
                result.append(Group(id: result.count, name: item.source, avatar: item.avatar, items: [(index, item)]))
            }
        }
        return result
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            if let problem, snapshot == nil {
                message(icon: "iphone", text: problem.text)
            } else if snapshot == nil {
                WristProgress().frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityLabel("Loading inbox")
            } else if snapshot?.items.isEmpty == true {
                message(icon: "tray", text: String(localized: "No questions waiting"))
            } else {
                list
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var waiting: Int { snapshot?.waiting ?? 0 }

    /// The title and the count sit left of the clock. The narrowest watch leaves about 90 pt, so
    /// the row drops the icon and then the title size before it would squeeze the count.
    private var header: some View {
        ViewThatFits(in: .horizontal) {
            headerRow(icon: true, titleSize: 14)
            headerRow(icon: false, titleSize: 14)
            headerRow(icon: false, titleSize: 12)
            headerRow(icon: false, titleSize: 12, shrinks: true)
        }
        .padding(.leading, 10).padding(.trailing, 63)
        .frame(maxWidth: .infinity, minHeight: 35, alignment: .leading)
        .background(Ink.canvas)
    }

    private func headerRow(icon: Bool, titleSize: CGFloat, shrinks: Bool = false) -> some View {
        HStack(spacing: 5) {
            if icon { SectionIcon(section: .inbox, size: 16) }
            Text("Inbox").font(.system(size: titleSize, weight: .semibold))
                .lineLimit(1).minimumScaleFactor(shrinks ? 0.6 : 1).fixedSize(horizontal: !shrinks, vertical: false)
                .accessibilityIdentifier("inbox-title")
            if waiting > 0 {
                Text(verbatim: waiting > 99 ? "99+" : String(waiting))
                    .font(.system(size: 12, weight: .bold)).monospacedDigit().lineLimit(1).fixedSize()
                    .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 18)
                    .foregroundStyle(Ink.canvas).background(Ink.needsYou, in: Capsule())
                    .accessibilityIdentifier("inbox-badge")
                    .accessibilityLabel(Text(verbatim: String(localized: "\(waiting) waiting")))
            }
            Spacer(minLength: 0)
        }
    }

    private func message(icon: String, text: String) -> some View {
        VStack(spacing: 6) {
            Image(systemName: icon).font(.system(size: 26)).accessibilityHidden(true)
            Text(verbatim: text).multilineTextAlignment(.center)
                .font(.system(size: 14)).foregroundStyle(Ink.secondary).minimumScaleFactor(0.82)
            Button(action: refresh) {
                Label("Refresh", systemImage: "arrow.clockwise").labelStyle(.titleAndIcon)
                    .font(.system(size: 14, weight: .medium))
                    .frame(maxWidth: .infinity, minHeight: 35).background(Ink.sunken, in: Capsule())
            }.disabled(busy).accessibilityIdentifier("inbox-refresh")
        }.padding(.horizontal, 8).frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(groups) { group in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 5) {
                            SourceFace(name: group.name, avatar: group.avatar)
                            Text(verbatim: group.name).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                            Spacer(minLength: 0)
                            Text(verbatim: String(group.items.count)).font(.system(size: 12)).monospacedDigit()
                                .foregroundStyle(Ink.secondary)
                        }.accessibilityElement(children: .combine)
                        ForEach(group.items, id: \.item.id) { entry in row(entry.item, index: entry.index) }
                    }
                }
                if let snapshot, snapshot.waiting > snapshot.items.count {
                    Text(verbatim: String(localized: "\(snapshot.waiting - snapshot.items.count) more. Check your iPhone."))
                        .font(.system(size: 12)).foregroundStyle(Ink.secondary)
                }
                Button(action: refresh) {
                    Label("Refresh", systemImage: "arrow.clockwise").labelStyle(.titleAndIcon)
                        .font(.system(size: 13)).frame(maxWidth: .infinity, minHeight: 33)
                        .background(Ink.sunken, in: Capsule())
                }.disabled(busy).accessibilityIdentifier("inbox-refresh")
            }.padding(.horizontal, 6).padding(.bottom, 8)
        }
    }

    private func row(_ item: InboxItem, index: Int) -> some View {
        Button { open(item) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: item.title).font(.system(size: 14, weight: .medium)).lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 3) {
                    if item.task { Text("Task") }
                    if item.kind == .unsupported { Image(systemName: "exclamationmark.triangle") }
                    Text(verbatim: item.kindLabel)
                }.font(.system(size: 11)).foregroundStyle(Ink.secondary)
            }
            .padding(8).frame(maxWidth: .infinity, alignment: .leading).frame(minHeight: 39)
            .background(Ink.sunken, in: RoundedRectangle(cornerRadius: 13)).contentShape(Rectangle())
        }
        .accessibilityIdentifier("inbox-row-\(index)")
        .accessibilityLabel(Text(verbatim: item.title))
        .accessibilityValue(Text(verbatim: item.task ? String(localized: "Task, \(item.kindLabel)") : item.kindLabel))
    }
}

extension InboxItem {
    var kindLabel: String {
        switch kind {
        case .choice: String(localized: "\(options.count) options")
        case .text: String(localized: "Text answer")
        case .form: String(localized: "\(steps.count) questions")
        case .approval: String(localized: "Plan approval")
        case .unsupported: String(localized: "Can't answer on the watch")
        }
    }

    var whyText: String {
        switch why {
        case .secret: String(localized: "This question needs a secret or credential, so it can't be answered on the watch for your safety.")
        case .connect: String(localized: "This question needs you to connect an account or authorize a service. That happens on a sign-in page, so it can't be answered on the watch.")
        case .plan: String(localized: "The watch can't show this whole plan, so it can't be approved here.")
        case .size: String(localized: "This question is too large for the watch to show.")
        case .other, nil: String(localized: "The watch doesn't support this kind of question.")
        }
    }
}

struct InboxDetail: View {
    let item: InboxItem
    /// Returns nil when the phone accepted the action.
    let act: (InboxAct) async -> LiveProblem?
    let close: () -> Void

    @State private var picked: Int?
    @State private var draft: String?
    @State private var typed = ""
    @State private var working = false
    @State private var problem: LiveProblem?
    @State private var done: String?
    @State private var confirmDismiss = false
    @State private var step = 0
    @State private var picks: [[Int]]
    @State private var said: [String?]

    init(item: InboxItem, act: @escaping (InboxAct) async -> LiveProblem?, close: @escaping () -> Void) {
        self.item = item
        self.act = act
        self.close = close
        _picks = State(initialValue: item.steps.map { _ in [] })
        _said = State(initialValue: item.steps.map { _ in nil })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                Button(action: close) {
                    Label("Back", systemImage: "chevron.left").labelStyle(.titleAndIcon)
                        .font(.system(size: 13, weight: .medium))
                        .frame(maxWidth: .infinity, minHeight: 33, alignment: .leading)
                }.disabled(working).accessibilityIdentifier("inbox-back")
                HStack(spacing: 5) {
                    SourceFace(name: item.source, avatar: item.avatar, size: 16)
                    Text(verbatim: item.task ? String(localized: "Task · \(item.source)") : item.source)
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.secondary).lineLimit(1)
                }
                Text(verbatim: item.title).font(.system(size: 16, weight: .semibold))
                if !item.body.isEmpty {
                    Text(verbatim: item.body + (item.cut ? "…" : "")).font(.system(size: 14))
                        .foregroundStyle(Ink.secondary).accessibilityIdentifier("inbox-body")
                    if item.cut {
                        Text("Shortened to fit here.").font(.system(size: 12)).foregroundStyle(Ink.muted)
                    }
                }
                if let done {
                    Label(done, systemImage: "checkmark.circle").font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Ink.running).accessibilityIdentifier("inbox-done")
                } else {
                    actions
                    if let problem {
                        Text(verbatim: problem.text).font(.system(size: 13)).foregroundStyle(Ink.needsYou)
                            .accessibilityIdentifier("inbox-problem")
                    }
                }
            }
            .padding(.horizontal, 6).padding(.bottom, 8)
            .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Ink.text).buttonStyle(Press()).privacySensitive()
    }

    @ViewBuilder private var actions: some View {
        switch item.kind {
        case .unsupported:
            VStack(alignment: .leading, spacing: 3) {
                Label(item.whyText, systemImage: "exclamationmark.triangle")
                    .font(.system(size: 13)).foregroundStyle(Ink.secondary)
                Text("You can snooze or skip it.").font(.system(size: 12)).foregroundStyle(Ink.muted)
            }.accessibilityIdentifier("inbox-unsupported")
        case .choice:
            if let draft {
                DraftPreview(recipient: item.source, text: draft)
                send(enabled: true) { await submit(.text(draft), String(localized: "Sent")) }
                small(String(localized: "Change choice"), id: "inbox-undo-words") { self.draft = nil }
            } else {
                ForEach(item.options.indices, id: \.self) { index in
                    let on = picked == index
                    // One primary action per screen: the first answer, until one is picked.
                    optionRow(item.options[index], on: on, multi: false, id: "inbox-option-\(index)",
                              primary: index == 0 && picked == nil && !working) { if !working { picked = index } }
                }
                if item.free { entry(id: "inbox-other", title: String(localized: "Other…")) { setDraft($0) } }
                send(enabled: picked != nil) { if let picked { await submit(.choose(picked), String(localized: "Sent")) } }
            }
        case .text:
            if let draft {
                DraftPreview(recipient: item.source, text: draft)
                send(enabled: true) { await submit(.text(draft), String(localized: "Sent")) }
            } else {
                entry(id: "inbox-compose", title: String(localized: "Type an answer")) { setDraft($0) }
            }
        case .form:
            form
        case .approval:
            approval
        }
        if !working { later }
        if working { WristProgress().frame(maxWidth: .infinity, minHeight: 30).accessibilityLabel("Sending") }
    }

    private func optionRow(_ text: String, on: Bool, multi: Bool, id: String, primary: Bool,
                           _ tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(alignment: .top, spacing: 5) {
                Image(systemName: on ? (multi ? "checkmark.square.fill" : "checkmark.circle.fill") : (multi ? "square" : "circle"))
                    .foregroundStyle(on ? Ink.needsYou : Ink.muted)
                Text(verbatim: text).multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }.font(.system(size: 15)).padding(8)
                .frame(maxWidth: .infinity, minHeight: 39, alignment: .leading)
                .background(on ? Ink.needsYou.opacity(0.16) : Ink.sunken, in: RoundedRectangle(cornerRadius: 13))
        }
        .doubleTap(primary)
        .disabled(working)
        .accessibilityIdentifier(id)
        .accessibilityValue(on ? String(localized: "Checked") : String(localized: "Unchecked"))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    // One question at a time, as the iPhone's form asks them all at once.
    private var last: Bool { step >= item.steps.count - 1 }
    private func answered(_ index: Int) -> Bool { said[index] != nil || !picks[index].isEmpty }
    private var unanswered: Int { item.steps.indices.filter { !answered($0) }.count }

    @ViewBuilder private var form: some View {
        if item.steps.indices.contains(step) {
            let current = item.steps[step]
            if item.steps.count > 1 {
                Text(verbatim: String(localized: "Question \(step + 1) / \(item.steps.count)")).font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Ink.secondary).accessibilityIdentifier("inbox-step")
            }
            if !current.text.isEmpty && current.text != item.title {
                Text(verbatim: current.text).font(.system(size: 15, weight: .semibold))
            }
            if current.multi { Text("Select several").font(.system(size: 12)).foregroundStyle(Ink.secondary) }
            ForEach(current.options.indices, id: \.self) { index in
                let on = picks[step].contains(index)
                optionRow(current.options[index], on: on, multi: current.multi, id: "inbox-option-\(index)",
                          primary: false) { toggle(index, multi: current.multi) }
            }
            if current.free {
                if let words = said[step] {
                    optionRow(words, on: true, multi: false, id: "inbox-words", primary: false) { said[step] = nil }
                } else {
                    entry(id: "inbox-other", title: current.options.isEmpty ? String(localized: "Type an answer") : String(localized: "Other…")) { setWords($0) }
                }
            }
            HStack(spacing: 4) {
                if step > 0 { small(String(localized: "Previous question"), id: "inbox-prev") { step -= 1 } }
                if !last {
                    Button { step += 1 } label: {
                        Text("Next question").font(.system(size: 15, weight: .semibold)).frame(maxWidth: .infinity, minHeight: 36)
                            .foregroundStyle(Ink.canvas).background(answered(step) ? Ink.text : Ink.muted, in: Capsule())
                    }.disabled(working || !answered(step)).doubleTap(answered(step) && !working)
                        .accessibilityIdentifier("inbox-next")
                }
            }
            if last {
                if unanswered > 0 && step > 0 {
                    Text(verbatim: String(localized: "\(unanswered) unanswered")).font(.system(size: 12)).foregroundStyle(Ink.needsYou)
                        .accessibilityIdentifier("inbox-left")
                }
                send(enabled: unanswered == 0) {
                    let replies = item.steps.indices.map { index in
                        said[index].map { InboxReply(words: $0) } ?? InboxReply(picks: picks[index].sorted())
                    }
                    await submit(.form(replies), String(localized: "Sent"))
                }
            }
        }
    }

    private func toggle(_ index: Int, multi: Bool) {
        guard !working else { return }
        said[step] = nil
        if picks[step].contains(index) { picks[step].removeAll { $0 == index } }
        else { picks[step] = multi ? picks[step] + [index] : [index] }
    }

    private func setWords(_ value: String) {
        guard let words = try? clean(value) else { problem = .large; return }
        problem = nil
        picks[step] = []
        said[step] = words
    }

    @ViewBuilder private var approval: some View {
        Button { Task { await submit(.approve, String(localized: "Approved")) } } label: {
            Label("Approve", systemImage: "checkmark.circle.fill").labelStyle(.titleAndIcon)
                .font(.system(size: 16, weight: .semibold)).frame(maxWidth: .infinity, minHeight: 40)
                .foregroundStyle(Ink.canvas).background(Ink.running, in: Capsule())
        }
        .disabled(working).doubleTap(!working)
        .accessibilityIdentifier("inbox-approve")
        small(String(localized: "Reject"), id: "inbox-reject", tint: Ink.needsYou) { await submit(.reject, String(localized: "Rejected")) }
    }

    @ViewBuilder private func entry(id: String, title: String, _ submit: @escaping (String) -> Void) -> some View {
        #if os(watchOS)
        TextFieldLink(prompt: Text(verbatim: String(localized: "Answer \(item.source)"))) {
            Label(title, systemImage: "mic").labelStyle(.titleAndIcon)
                .font(.system(size: 15, weight: .medium)).frame(maxWidth: .infinity, minHeight: 36)
                .foregroundStyle(Ink.canvas).background(Ink.text, in: Capsule())
        } onSubmit: { submit($0) }
        .accessibilityIdentifier(id)
        #else
        TextField(title, text: $typed).onSubmit { submit(typed); typed = "" }
            .accessibilityIdentifier(id)
        #endif
    }

    private func setDraft(_ value: String) {
        do { draft = try clean(value); problem = nil }
        catch let e as WristInputError { problem = nil; if e == .tooLong { self.problem = .large } }
        catch { problem = nil }
    }

    private func send(enabled: Bool, _ commit: @escaping () async -> Void) -> some View {
        WristSendButton(enabled: enabled && !working, recipient: item.source, doubleTap: enabled) {
            Task { await commit() }
        }
    }

    @ViewBuilder private var later: some View {
        VStack(spacing: 4) {
            HStack(spacing: 4) {
                small(String(localized: "In 1 hour"), id: "inbox-snooze-hour") { await submit(.snooze(.hour), String(localized: "Snoozed")) }
                small(String(localized: "Tomorrow 9:00"), id: "inbox-snooze-tomorrow") { await submit(.snooze(.tomorrow), String(localized: "Snoozed")) }
            }
            if confirmDismiss {
                HStack(spacing: 4) {
                    small(String(localized: "Cancel"), id: "inbox-dismiss-cancel") { confirmDismiss = false }
                    small(String(localized: "Confirm skip"), id: "inbox-dismiss-confirm", tint: Ink.needsYou) { await submit(.dismiss, String(localized: "Skipped")) }
                }
            } else {
                small(String(localized: "Skip this question"), id: "inbox-dismiss") { confirmDismiss = true }
            }
        }.padding(.top, 2)
    }

    private func small(_ title: String, id: String, tint: Color = Ink.sunken,
                       _ run: @escaping () async -> Void) -> some View {
        Button { Task { await run() } } label: {
            Text(verbatim: title).font(.system(size: 13, weight: .medium)).lineLimit(1).minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, minHeight: 33).background(tint, in: Capsule())
                .foregroundStyle(tint == Ink.sunken ? Ink.text : Ink.canvas).contentShape(Capsule())
        }.disabled(working).accessibilityIdentifier(id)
    }

    @MainActor private func submit(_ action: InboxAct, _ message: String) async {
        guard !working else { return }
        working = true
        problem = nil
        let result = await act(action)
        working = false
        confirmDismiss = false
        if let result {
            problem = result
            return
        }
        done = message
        #if os(watchOS)
        WKInterfaceDevice.current().play(.success)
        #endif
        try? await Task.sleep(for: .milliseconds(900))
        close()
    }
}

/// Group thumbnails survive relaunches in Caches, and the system may drop them.
enum PhotoCache {
    private static var folder: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("group-photos", isDirectory: true)
    }
    static func read(_ tag: String) -> Data? {
        guard tag.count <= 16, tag.allSatisfy(\.isHexDigit), let url = folder?.appendingPathComponent(tag) else { return nil }
        return try? Data(contentsOf: url)
    }
    static func clear() {
        if let folder { try? FileManager.default.removeItem(at: folder) }
    }
    static func write(_ tag: String, _ data: Data) {
        guard tag.count <= 16, tag.allSatisfy(\.isHexDigit), let folder else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: folder.appendingPathComponent(tag), options: .atomic)
    }
}
