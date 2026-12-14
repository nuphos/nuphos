import Foundation
import CryptoKit

// Project a single Bot from the iPhone pending listing. Never forward the
// response or retain another conversation. Children are separate sessions.
struct PhoneQuestions {
    struct Entry {
        let request: String
        let card: WristChoice
        let asked: Date
    }
    let entries: [Entry]
    let onPhone: Bool
    var batch: ChoiceBatch {
        var cards: [WristChoice] = []
        var budget = 39000
        for entry in entries {
            guard let data = try? JSONEncoder().encode(entry.card), data.count + 1 <= budget,
                  cards.count < 10 else { break }
            cards.append(entry.card)
            budget -= data.count + 1
        }
        return ChoiceBatch(cards: cards, count: entries.count, onPhone: onPhone)
    }

    private static let allowed = Set([
        "id","category","question","body","options","multiSelect","askedAt","status",
        "channelId","snoozedUntil","updatedAt","expiresAt"
    ])
    private static func date(_ raw: Any?) -> Date? {
        guard let s = raw as? String else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }
    static func validID(_ id: String) -> Bool {
        (1...200).contains(id.utf8.count) && id.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        }
    }
    // Defense in depth for mislabeled cards. Don't strip part of a question.
    private static func plain(_ string: String) -> Bool {
        let t = string.precomposedStringWithCompatibilityMapping.lowercased()
        guard !t.unicodeScalars.contains(where: {
            $0.properties.generalCategory == .format || ($0.properties.generalCategory == .control && $0 != "\n" && $0 != "\r")
        }) else { return false }
        let compact = t.components(separatedBy: .whitespacesAndNewlines).joined()
        let terms = ["http:", "https:", "://", "www.", "](", "\u{60}\u{60}\u{60}", "附件", "檔案", "文件下載",
                     "登入", "登錄", "登录", "密碼", "密码", "驗證", "验证", "憑證", "凭证",
                     "授權", "授权", "核准", "批准", "允許", "允许", "權限", "权限", "機密", "机密",
                     "金鑰", "密鑰", "密钥", "私鑰", "口令", "付款", "扣款", "刪除", "删除",
                     "login", "signin", "approve", "approval", "permission", "authoriz", "authenticat",
                     "credential", "password", "passcode", "verificationcode", "2fa", "otpcode",
                     "apikey", "privatekey", "secret", "token", "attachment", "confidential"]
        return !terms.contains(where: compact.contains)
    }

    static func parse(_ row: [String: Any], for selected: DirectSelection,
                      now: Date = Date()) throws -> Self {
        let row = row.filter { !($0.value is NSNull) }
        guard row["sessionId"] as? String == selected.bot,
              row["teamId"] as? String == selected.team,
              row["userId"] as? String == selected.account,
              row["isOwner"] as? Bool == true, row["readOnly"] as? Bool == false,
              row["kind"] as? String != "channel", row["archivedAt"] == nil,
              row["parentSessionId"] == nil, row["avatar"] as? String != nil
        else { throw LiveProblem.usePhone }
        guard let requests = row["inputRequests"] as? [[String: Any]] else {
            if row["inputRequests"] == nil { return Self(entries: [], onPhone: false) }
            throw LiveProblem.usePhone
        }
        var entries = [Entry](), phone = false, seen = Set<String>()
        for raw in requests {
            let q = raw.filter { !($0.value is NSNull) }
            guard q["status"] as? String == "open" else { continue }
            if let origin = q["channelId"], origin as? String != selected.channel { continue }
            if let expiry = q["expiresAt"], date(expiry).map({ $0 <= now }) ?? true { continue }
            if let snooze = q["snoozedUntil"], date(snooze).map({ $0 > now }) ?? true { continue }
            guard let request = q["id"] as? String, Self.validID(request),
                  seen.insert(request).inserted else { throw LiveProblem.usePhone }
            guard q["category"] as? String == "preference",
                  (!["active","pending"].contains(row["botOnboarding"] as? String ?? "") ||
                   q["channelId"] as? String == selected.channel),
                  Set(q.keys).isSubset(of: allowed),
                  let asked = date(q["askedAt"]),
                  let title = q["question"] as? String, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  title.count <= 240,
                  q["body"] == nil || q["body"] is String,
                  q["multiSelect"] == nil || q["multiSelect"] is Bool,
                  let choices = q["options"] as? [String], (2...10).contains(choices.count),
                  Set(choices.map { $0.precomposedStringWithCompatibilityMapping }).count == choices.count,
                  choices.allSatisfy({ !$0.isEmpty && $0 == $0.trimmingCharacters(in: .whitespacesAndNewlines)
                    && $0.utf16.count <= 300 && plain($0) })
            else { phone = true; continue }
            let body = q["body"] as? String ?? ""
            guard body.count <= 1600, plain(title), plain(body),
                  try JSONSerialization.data(withJSONObject: q).count <= 14000
            else { phone = true; continue }
            // Bind the reviewed text, order, revision and current phone selection.
            let data = try JSONSerialization.data(withJSONObject: [selected.selection.uuidString, q],
                                                  options: [.sortedKeys])
            let key = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            let card = WristChoice(id: key, title: title, body: body, options: choices,
                                   multiple: q["multiSelect"] as? Bool == true)
            entries.append(Entry(request: request, card: card, asked: asked))
        }
        entries.sort { $0.asked == $1.asked ? $0.request < $1.request : $0.asked < $1.asked }
        return Self(entries: entries, onPhone: phone)
    }
}
