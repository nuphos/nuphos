import Foundation

// The languages Desktop ships; every string needs all of them unless it is marked not to be translated.
let languages: Set = ["zh-Hant", "zh-Hans", "ja", "ko", "th", "id", "es", "fr"]
let reviewedLegal: Set = ["zh-Hant", "zh-Hans"]
let file = URL(filePath: CommandLine.arguments[1])
let catalog = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
let strings = catalog["strings"] as! [String: [String: Any]]
// The device wording check is for the iPhone catalog; the watch has its own.
if file.lastPathComponent == "Localizable.xcstrings" && file.path.contains("/Shared/") {
    let deviceKeys = [
        "This iPhone", "Use this iPhone", "Stop using this iPhone",
        "Works only while Nuphos is open on this iPhone.",
        "Nuphos signed this iPhone out. Turn it on again to reconnect.",
        "Close and reopen Nuphos to use this iPhone with this account.",
        "This iPhone's runtime could not start."
    ]
    // These name the iPad on an iPad and say "phone", not "iPhone", elsewhere.
    let phoneKeys = [
        "A free computer from us, or your own Mac or PC. Either way they keep working when your phone is locked, and you can open the Dock anytime to see what they’re doing.",
        "InstaBox runs computers. Your Nuphos computer is one of them, so your Bots keep their files and tools in one place and keep working when your phone is locked.",
        "Paste from phone", "Copy to phone"
    ]
    for key in deviceKeys + phoneKeys {
        let locales = strings[key]?["localizations"] as? [String: Any]
        for language in languages.union(["en"]) {
            let locale = locales?[language] as? [String: Any]
            let variations = locale?["variations"] as? [String: Any]
            let devices = variations?["device"] as? [String: Any]
            let text = { (variant: String) in
                ((devices?[variant] as? [String: Any])?["stringUnit"] as? [String: String])?["value"] ?? ""
            }
            precondition(text("ipad").contains("iPad"), "\(key) needs iPad wording in \(language)")
            let other = text("other")
            precondition(
                phoneKeys.contains(key) ? !other.isEmpty && !other.contains("iPad") : other.contains("iPhone"),
                "\(key) needs iPhone wording in \(language)")
        }
    }
}

var translated = 0
// Every machine is a computer; there is no "cloud computer" (or cloud machine) beside it.
let cloudComputer = try NSRegularExpression(
    pattern: "cloud[ -]?(computer|machine)|(computer|machine)s? in the cloud|雲端電腦|雲電腦|云电脑|云端电脑|クラウドコンピュータ|클라우드 컴퓨터|(computadoras?|ordenador(es)?|máquinas?)( Linux)? en la nube|(ordinateurs?|machines?)( \\p{L}+)? (cloud|dans le cloud)|komputer cloud|คอมพิวเตอร์คลาวด์",
    options: [.caseInsensitive])
// Users meet Bots, Tasks and runtimes, never "agents" (#3250, #4145).
let agent = try NSRegularExpression(
    pattern: "\\b(sub-?)?agen(ts?|tes?)?\\b|代理|エージェント|에이전트|เอเจนต์",
    options: [.caseInsensitive])
for (key, entry) in strings {
    let comment = entry["comment"] as? String ?? ""
    let text = key + (String(data: try JSONSerialization.data(withJSONObject: entry), encoding: .utf8) ?? "")
    precondition(
        cloudComputer.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) == nil,
        "\"\(key)\" calls a computer a cloud computer; every machine in Nuphos is a computer")
    // Consent text keeps "AI agents" until its reviewed rewording lands (#3031).
    precondition(
        comment.contains("Legal text") || agent.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) == nil,
        "\"\(key)\" says agent; use Bot, Task or runtime (#4145)")
    let present = languages.intersection((entry["localizations"] as? [String: Any] ?? [:]).keys)
    // Legal and consent text ships in English except in the languages a native speaker reviewed (#3031).
    if comment.contains("Legal text") {
        precondition(present == reviewedLegal, "\"\(key)\" is legal text translated in \(present.sorted()), reviewed in \(reviewedLegal.sorted())")
        continue
    }
    if entry["shouldTranslate"] as? Bool == false { continue }
    precondition(present == languages, "\"\(key)\" is missing \(languages.subtracting(present).sorted())")
    translated += 1
}
precondition(!strings.isEmpty, "No strings in \(file.path)")
print("String catalog passed: \(translated) of \(strings.count) strings translated")
