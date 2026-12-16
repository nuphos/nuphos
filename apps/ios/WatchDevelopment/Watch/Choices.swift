import SwiftUI
import WatchKit

@MainActor
final class QuestionState: ObservableObject {
    @Published private(set) var batch: ChoiceBatch?
    @Published private(set) var error: LiveProblem?
    @Published private(set) var answering: String?
    @Published private(set) var done = false
    @Published private(set) var busy = false
    @Published var picks: [String: Set<Int>] = [:]
    private var blocked = Set<String>()
    private var uncertain = Set<String>()
    private var repeatCheck = false
    var sending: Bool { answering != nil }

    func refresh(_ target: LiveTarget, link: PhoneLink) async {
        guard !sending, link.live?.id == target.id, target.writable else { return }
        if busy { repeatCheck = true; return }
        busy = true
        defer { busy = false }
        repeat {
            repeatCheck = false
            let response = await WristTransport.call(.questions(selection: target.id))
            guard link.live?.id == target.id, !sending else { return }
            switch response {
            case .questions(var value):
                let open = Set(value.cards.map(\.id))
                uncertain.formIntersection(open)
                value.cards.removeAll { blocked.contains($0.id) }
                picks = picks.filter { open.contains($0.key) && !blocked.contains($0.key) }
                batch = value
                error = uncertain.isEmpty ? nil : .uncertain
            case .failure(let failure): failed(failure, target, link)
            default: failed(.service, target, link)
            }
        } while repeatCheck && !sending && link.live?.id == target.id
    }

    private func failed(_ failure: LiveProblem, _ target: LiveTarget, _ link: PhoneLink) {
        if [.changed, .login, .denied, .usePhone, .readOnly].contains(failure) {
            batch = nil
            picks = [:]
        }
        error = failure
        if [.changed, .login, .denied].contains(failure) { link.invalidate(target.id) }
    }

    func submit(_ item: WristChoice, indices: [Int], to target: LiveTarget, link: PhoneLink) {
        guard target.writable, link.live?.id == target.id, batch?.cards.contains(item) == true,
              !blocked.contains(item.id), !sending, picks[item.id]?.sorted() == indices,
              item.picks(indices) != nil else { return }
        answering = item.id
        done = false
        Task { @MainActor in
            let response = await WristTransport.call(.answer(selection: target.id, card: item.id,
                                                             indices: indices, confirmed: true))
            defer { answering = nil }
            guard link.live?.id == target.id else { return }
            switch response {
            case .answered(let id) where id == item.id:
                blocked.insert(id)
                error = nil
                done = true
                WKInterfaceDevice.current().play(.success)
            case .failure(let reason):
                if reason == .uncertain { uncertain.insert(item.id); blocked.insert(item.id) }
                if reason == .outdated { blocked.insert(item.id) }
                failed(reason, target, link)
            default:
                uncertain.insert(item.id)
                blocked.insert(item.id)
                failed(.uncertain, target, link)
            }
            if blocked.contains(item.id) {
                picks.removeValue(forKey: item.id)
                batch?.cards.removeAll { $0.id == item.id }
            }
        }
    }
}

// Plain inline content, using the conversation's single scrolling surface.
struct ChoicePanel: View {
    let card: WristChoice
    let bot: String
    let position: String
    let active: Bool
    let sending: Bool
    @Binding var picks: Set<Int>
    let commit: ([Int]) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Text(card.multiple ? String(localized: "Select several") : String(localized: "Select one"))
                Spacer(minLength: 0)
                Text(verbatim: position).monospacedDigit()
            }.font(.system(size: 13, weight: .semibold)).foregroundStyle(Ink.needsYou)
            Text(verbatim: bot).font(.system(size: 13, weight: .medium)).foregroundStyle(Ink.secondary)
            Text(verbatim: card.title).font(.system(size: 16, weight: .semibold))
            if !card.body.isEmpty {
                Text(verbatim: card.body).font(.system(size: 14)).foregroundStyle(Ink.secondary)
            }
            ForEach(card.options.indices, id: \.self) { idx in
                let checked = picks.contains(idx)
                Button {
                    guard active, !sending else { return }
                    picks = card.toggling(idx, in: picks)
                } label: {
                    HStack(alignment: .top, spacing: 5) {
                        let mark = card.multiple ? (checked ? "checkmark.square.fill" : "square")
                                                 : (checked ? "checkmark.circle.fill" : "circle")
                        Image(systemName: mark).foregroundStyle(checked ? Ink.needsYou : Ink.muted)
                        Text(verbatim: card.options[idx]).multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }.font(.system(size: 15)).padding(8)
                        .frame(maxWidth: .infinity, minHeight: 39, alignment: .leading)
                        .background(checked ? Ink.needsYou.opacity(0.16) : Ink.sunken,
                                    in: RoundedRectangle(cornerRadius: 13))
                }.disabled(!active || sending)
                    .accessibilityIdentifier("option-\(idx)").accessibilityValue(checked ? String(localized: "Checked") : String(localized: "Unchecked"))
                    .accessibilityAddTraits(checked ? .isSelected : [])
            }
            if sending {
                WristProgress().frame(maxWidth: .infinity, minHeight: 36).accessibilityLabel("Sending answer")
            } else {
                WristSendButton(enabled: active && !picks.isEmpty, recipient: bot, count: picks.count) {
                    guard active, !sending, card.picks(picks.sorted()) != nil else { return }
                    commit(picks.sorted())
                }
            }
        }.buttonStyle(Press()).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 5).foregroundStyle(Ink.text).privacySensitive()
    }
}

// Used for both final actions. Only tapping this control commits.
struct WristSendButton: View {
    let enabled: Bool
    let recipient: String
    var count: Int? = nil
    var group = false
    /// Double Tap (Series 9 / Ultra 2 and later) runs this button. Only one per screen.
    var doubleTap = false
    let commit: () -> Void

    var body: some View {
        Button {
            guard enabled else { return }
            commit()
        } label: {
            Text(group ? String(localized: "Send to group")
                 : count.map { $0 > 0 ? String(localized: "Send · \($0)") : String(localized: "Send") } ?? String(localized: "Send"))
                .font(.system(size: 14, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.82)
                .frame(maxWidth: .infinity, minHeight: 36)
                .foregroundStyle(Ink.canvas)
                .background(count == nil ? Ink.text : Ink.needsYou, in: Capsule())
                .contentShape(Capsule())
        }.disabled(!enabled).opacity(enabled ? 1 : 0.42)
            .doubleTap(doubleTap && enabled)
            .accessibilityIdentifier(count == nil ? "sendMessage" : "sendPreference")
            .accessibilityLabel(Text(verbatim: group ? String(localized: "Send to group, \(recipient)") : String(localized: "Send to \(recipient)")))
            .accessibilityValue(count.map { String(localized: "\($0) selected") } ?? String(localized: "Text message"))
    }
}

extension View {
    /// Marks the screen's single primary action for the Double Tap gesture.
    @ViewBuilder func doubleTap(_ on: Bool) -> some View {
        #if os(watchOS)
        handGestureShortcut(.primaryAction, isEnabled: on)
        #else
        self  // Double Tap exists only on the watch. The panel host runs on an iOS simulator.
        #endif
    }
}

struct DraftPreview: View {
    let recipient: String
    let text: String
    var body: some View {
        VStack(alignment: .trailing, spacing: 3) {
            Text(verbatim: String(localized: "To \(recipient)")).font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.secondary)
            Text(verbatim: text).font(.system(size: 15))
                .padding(.horizontal, 8).padding(.vertical, 6)
                .background(Ink.sunken, in: RoundedRectangle(cornerRadius: 11))
                .overlay { RoundedRectangle(cornerRadius: 11).stroke(Ink.secondary, style: StrokeStyle(dash: [3])) }
        }.lineLimit(nil).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityElement(children: .combine).privacySensitive()
    }
}
