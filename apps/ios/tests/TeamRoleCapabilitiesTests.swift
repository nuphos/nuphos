import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

private func read(_ path: String) -> String {
    guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { print("FAIL: cannot read \(path)"); exit(1) }
    return text
}

private func matches(_ pattern: String, in text: String) -> [[String]] {
    let regex = try! NSRegularExpression(pattern: pattern)
    return regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).map { match in
        (1..<match.numberOfRanges).map { String(text[Range(match.range(at: $0), in: text)!]) }
    }
}

/// `case 'X':` followed by `t('…')` in one of memberRows.ts's switches, keyed by X.
private func desktopCopy(_ function: String, in source: String) -> [String: String] {
    let start = source.range(of: "function \(function)(")!.upperBound
    let body = source[start...]
    let end = body.range(of: "\n}\n")!.lowerBound
    let cases = matches(#"case '([A-Za-z-]+)':\s*return t\(\s*'([^']+)',?\s*\)"#, in: String(body[..<end]))
    return Dictionary(uniqueKeysWithValues: cases.map { ($0[0], $0[1]) })
}

/// Desktop's locale names and the catalog's for the same language.
private let locales = ["es": "es", "fr": "fr", "id": "id", "ja": "ja", "ko": "ko", "th": "th", "zh-CN": "zh-Hans", "zh-TW": "zh-Hant"]

/// The app's role words against Desktop's, which the backend checks against its route gates (#6839).
/// Arguments: Desktop's `src` directory, then the app's string catalog.
@main
enum TeamRoleCapabilitiesTests {
    static func main() {
        let args = CommandLine.arguments
        check(args.count == 3, "usage: TeamRoleCapabilitiesTests <desktop/src> <Localizable.xcstrings>")
        let desktop = args[1]

        // The rows, row for row and in order.
        let table = matches(#"id: '([a-z-]+)',\s*minRole: '([A-Z]+)'"#, in: read("\(desktop)/types/team-role-capabilities.ts"))
        let desktopRows = table.map { "\($0[0]):\($0[1])" }
        let rows = TeamRoleCapability.all.map { "\($0.id):\($0.minRole)" }
        check(desktopRows.count == 13, "Desktop's table has its 13 rows, got \(desktopRows.count)")
        check(rows == desktopRows, "the app's rows are Desktop's, in order\n  app:     \(rows)\n  desktop: \(desktopRows)")

        // What each role can and can't do.
        let viewer = TeamRoleCapability.split(for: "VIEWER")
        check(viewer.can.map(\.id) == ["view-team", "chat", "query-databases"],
              "a Viewer can see the team, chat and query its databases read-only, got \(viewer.can.map(\.id))")
        check(viewer.cannot.first?.id == "use-credentials", "a Viewer can't use the team's credentials")
        let editor = TeamRoleCapability.split(for: "EDITOR")
        check(editor.cannot.map(\.id) == ["connect-integrations", "manage-members", "manage-team-settings"],
              "an Editor can't connect integrations, manage members or team settings, got \(editor.cannot.map(\.id))")
        check(TeamRoleCapability.split(for: "ADMINISTRATOR").cannot.isEmpty, "an Administrator can do everything")
        check(TeamRoleCapability.split(for: "OWNER").can.isEmpty && TeamRoleCapability.split(for: nil).can.isEmpty,
              "a role the app does not know reaches nothing")

        // The words, Desktop's English.
        let source = read("\(desktop)/views/members/memberRows.ts")
        let labels = desktopCopy("capabilityLabel", in: source)
        let summaries = desktopCopy("roleSummary", in: source)
        for row in TeamRoleCapability.all {
            check(row.label == labels[row.id], "\(row.id) reads as on Desktop\n  app:     \(row.label)\n  desktop: \(labels[row.id] ?? "none")")
        }
        for role in TeamRoleCapability.roleOrder {
            check(TeamRoleCapability.summary(role) == summaries[role],
                  "\(role)'s summary reads as on Desktop\n  app:     \(TeamRoleCapability.summary(role) ?? "none")\n  desktop: \(summaries[role] ?? "none")")
        }
        check(TeamRoleCapability.summary("OWNER") == nil, "a role the app does not know has no summary")

        // And Desktop's translations of them, in every language both ship.
        let catalog = try! JSONSerialization.jsonObject(with: Data(read(args[2]).utf8)) as! [String: Any]
        let strings = catalog["strings"] as! [String: Any]
        let english = TeamRoleCapability.all.map(\.label) + TeamRoleCapability.roleOrder.compactMap(TeamRoleCapability.summary)
        for (desktopLocale, appLocale) in locales {
            let translations = try! JSONSerialization.jsonObject(with: Data(read("\(desktop)/i18n/locales/\(desktopLocale).json").utf8)) as! [String: Any]
            for key in english {
                let entry = (strings[key] as? [String: Any])?["localizations"] as? [String: Any]
                let unit = (entry?[appLocale] as? [String: Any])?["stringUnit"] as? [String: Any]
                let value = unit?["value"] as? String
                check(value != nil, "the catalog translates \"\(key)\" into \(appLocale)")
                check(value == translations[key] as? String,
                      "\(appLocale) reads as Desktop's \(desktopLocale) for \"\(key)\"\n  app:     \(value ?? "none")\n  desktop: \(translations[key] as? String ?? "none")")
            }
        }
        print("TeamRoleCapabilitiesTests passed")
    }
}
