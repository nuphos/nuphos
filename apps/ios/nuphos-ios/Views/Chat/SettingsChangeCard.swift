import SwiftUI

/// What a Bot changed about itself: name and face as before → after, the instructions behind a
/// toggle as a line diff, with a −/+ gutter so the change is not told by color alone.
struct SettingsChangeCard: View {
    let changes: [ToolCard.SettingsChange]
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Settings changed").font(.body.weight(.medium)).foregroundStyle(Theme.heading)
            ForEach(changes, id: \.field) { change in
                if change.field == .instructions {
                    instructions(change)
                } else {
                    row(change)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: 520, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.outline))
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("settingsChange.card")
    }

    private func row(_ change: ToolCard.SettingsChange) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(change.field == .name ? "Name" : "Avatar").font(.footnote).foregroundStyle(Theme.muted).frame(width: 72, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                Text(Self.shown(change, change.from)).strikethrough().foregroundStyle(Theme.muted)
                Text(verbatim: "→ \(Self.shown(change, change.to))")
            }
            .font(.footnote)
        }
    }

    /// A catalog face by its name; any other value is a photo someone uploaded.
    private static func shown(_ change: ToolCard.SettingsChange, _ value: String) -> String {
        if value.isEmpty { return String(localized: "Empty") }
        guard change.field == .avatar else { return value }
        guard BotAvatars.files.contains("\(value).svg") else { return String(localized: "Custom") }
        return value.drop(while: { $0.isNumber }).dropFirst().replacingOccurrences(of: "-", with: " ").capitalizedFirst
    }

    private func instructions(_ change: ToolCard.SettingsChange) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Instructions").font(.footnote).foregroundStyle(Theme.muted)
            Button(open ? "Hide changes" : "Show changes") { open.toggle() }
                .font(.footnote.weight(.medium))
                .accessibilityIdentifier("settingsChange.toggle")
            if open {
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(DiffLine.between(change.from, change.to).enumerated()), id: \.offset) { _, line in
                            HStack(spacing: 6) {
                                Text(line.gutter)
                                Text(line.text.isEmpty ? " " : line.text)
                            }
                            .foregroundStyle(line.kind == .removed ? Color.red : line.kind == .added ? Theme.heading : Theme.muted)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(line.spoken.map { "\($0): \(line.text)" } ?? line.text)
                        }
                    }
                    .font(.system(.footnote, design: .monospaced))
                }
                .accessibilityIdentifier("settingsChange.diff")
            }
        }
    }
}

private extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

/// One line of a before/after text, kept, removed or added.
struct DiffLine: Equatable {
    enum Kind { case same, removed, added }
    var kind: Kind
    var text: String

    var gutter: String { kind == .removed ? "−" : kind == .added ? "+" : " " }
    var spoken: String? {
        switch kind {
        case .removed: String(localized: "Removed")
        case .added: String(localized: "Added")
        case .same: nil
        }
    }

    /// Past this many lines on a side a full diff is not worth its cost.
    private static let limit = 400

    static func between(_ from: String, _ to: String) -> [DiffLine] {
        func lines(_ text: String) -> [String] { text.isEmpty ? [] : text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) }
        let a = lines(from.replacingOccurrences(of: "\r\n", with: "\n")), b = lines(to.replacingOccurrences(of: "\r\n", with: "\n"))
        var head = 0
        while head < a.count, head < b.count, a[head] == b[head] { head += 1 }
        var tail = 0
        while tail < a.count - head, tail < b.count - head, a[a.count - 1 - tail] == b[b.count - 1 - tail] { tail += 1 }
        let x = Array(a[head..<(a.count - tail)]), y = Array(b[head..<(b.count - tail)])
        var middle: [DiffLine] = []
        if x.count > limit || y.count > limit {
            middle = x.map { DiffLine(kind: .removed, text: $0) } + y.map { DiffLine(kind: .added, text: $0) }
        } else {
            let difference = y.difference(from: x)
            var removed = Set<Int>(), inserted = Set<Int>()
            for change in difference {
                switch change {
                case .remove(let offset, _, _): removed.insert(offset)
                case .insert(let offset, _, _): inserted.insert(offset)
                }
            }
            var i = 0, j = 0
            while i < x.count || j < y.count {
                if i < x.count, removed.contains(i) { middle.append(DiffLine(kind: .removed, text: x[i])); i += 1 }
                else if j < y.count, inserted.contains(j) { middle.append(DiffLine(kind: .added, text: y[j])); j += 1 }
                else { middle.append(DiffLine(kind: .same, text: x[i])); i += 1; j += 1 }
            }
        }
        let kept = { (slice: ArraySlice<String>) in slice.map { DiffLine(kind: .same, text: $0) } }
        return kept(a[..<head]) + middle + kept(a[(a.count - tail)...])
    }
}
