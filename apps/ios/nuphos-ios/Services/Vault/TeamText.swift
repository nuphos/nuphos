import Foundation

/// The text of a conversation in an end-to-end encrypted team (nuphos/nuphos#7149), sealed and opened in the
/// JSON the API carries, as Desktop does (`apps/desktop/electron/vault/conversation.ts`). A value is bound to
/// its team and conversation. One that cannot open reads as `noKey` or `elsewhere`, never as ciphertext.
nonisolated struct TeamText {
    /// Starts a text that stands for one that did not open. Invisible, and never sent anywhere.
    static let unreadable = "\u{2063}\u{2063}"
    /// `text` as it came, without `unreadable`: only what this device could not open starts with it.
    static func unmarked(_ text: String) -> String { text.replacingOccurrences(of: unreadable, with: "", options: .literal) }
    static let mark = "e2e1."
    /// Starts a title or a Bot's name. They are sealed for one place, not for their conversation, so one opens
    /// wherever it is quoted: a list, a card, a mention.
    static let named = "sealed-for:\(name):"
    private static let name = "name"

    let teamId: String
    let keys: [Int: Data]
    /// What a value reads as when this device has no key of its version, or it was sealed for another place.
    var noKey = ""
    var elsewhere = ""

    private struct NoKey: Error {}

    /// What of a message leaves, besides its parts: the server keeps the rest itself.
    private static let message: Set = ["id", "role", "turnOrigin", "turnKind"]
    /// What of a part leaves, by its type. Of one that is not here only the type leaves, which the server refuses.
    private static let parts: [String: Set<String>] = [
        "text": ["type", "text", "messageId", "phase"],
        "reasoning": ["type", "text", "startedAt", "completedAt"],
        "step-start": ["type"],
        "turn-interrupted": ["type", "id", "reason", "cause", "createdAt", "message"],
        "local-file": ["type", "path"],
        "memory-ingest": ["type", "id", "sessionId", "kind", "createdAt", "text"],
        "data-steering": ["type", "data"],
        "tool": [
            "type", "toolCallId", "toolName", "state", "startedAt", "completedAt", "parentToolUseId", "subagent",
            "input", "output", "errorText", "approval",
        ],
    ]
    private static let approval: Set = ["id", "signature", "approved", "source"]
    private static let steer: Set = ["id", "text", "upload"]
    /// The fields that hold a part's own words.
    private static let words = ["text", "message", "path"]
    /// What a tool's answer says about its shape rather than in words.
    private static let shape: Set = ["type:text", "type:content", "type:diff", "ai.nuphos/toolPresentation:runtime"]
    /// The chat or Task a call is about, which the server checks the call against.
    private static let targets: Set = ["channelId", "threadId"]
    /// How Codex and Antigravity name the MCP tool a call runs, around its arguments.
    private static let wrapped = [["arguments", "server", "tool"], ["Arguments", "ServerName", "ToolName"]]
    /// Lists whose rows are conversations.
    private static let rows: Set = ["conversations", "parents", "children", "agents", "chats"]

    private func place(_ sessionId: String, _ key: String?) -> TeamEnvelope.Place {
        key == "title"
            ? .init(teamId: teamId, kind: "title", recordId: sessionId, field: "title")
            : .init(teamId: teamId, kind: "message", recordId: sessionId, field: "text")
    }

    func seal(_ text: String, in sessionId: String, key: String? = nil) throws -> String {
        try seal(text, at: place(sessionId, key))
    }

    private func seal(_ text: String, at place: TeamEnvelope.Place) throws -> String {
        guard let newest = keys.max(by: { $0.key < $1.key }) else { throw NoKey() }
        return try TeamEnvelope.seal(text, version: newest.key, at: place, with: newest.value)
    }

    /// Settings for one of a computer's agents, as the one call only that computer opens, once
    /// (`apps/desktop/electron/vault/device-settings.ts`).
    func sealSettings(_ value: [String: Any], for deviceId: String, _ request: String, agent: String) throws -> String {
        let call: [String: Any] = [
            "id": UUID().uuidString, "sentAt": Int(Date.now.timeIntervalSince1970 * 1000), "device": deviceId, "tool": request,
            "args": ["agent": agent, "value": value],
        ]
        let json = try JSONSerialization.data(withJSONObject: call, options: .withoutEscapingSlashes)
        return try seal(
            String(decoding: json, as: UTF8.self), at: .init(teamId: teamId, kind: "message", recordId: deviceId, field: "call"))
    }

    func sealName(_ name: String) throws -> String { try Self.named + seal(name, in: Self.name) }

    /// A message as a turn or a transcript sends it: what the server reads of it, with the words of its parts sealed.
    func sealMessage(_ message: Any, in sessionId: String) throws -> Any {
        guard let given = message as? [String: Any], let parts = given["parts"] as? [Any] else { return message }
        var sealed = Self.only(Self.message, of: given)
        if let metadata = given["metadata"] as? [String: Any] {
            var kept = Self.only(["turnOrigin", "turnKind"], of: metadata)
            kept["mentions"] = (metadata["mentions"] as? [Any])?.map { Self.only(["id"], of: $0) }
            sealed["metadata"] = kept
        }
        sealed["parts"] = try parts.compactMap { part in
            guard let part = part as? [String: Any], let type = part["type"] as? String else { return part }
            // Which sources and memories a reply drew on is the server's to say.
            return type.hasPrefix("source-") || type == "memory-provenance" ? nil : try sealPart(part, type, in: sessionId)
        }
        return sealed
    }

    private static func only(_ fields: Set<String>, of value: Any) -> [String: Any] {
        (value as? [String: Any] ?? [:]).filter { fields.contains($0.key) }
    }

    private func sealPart(_ sent: [String: Any], _ type: String, in sessionId: String) throws -> [String: Any] {
        let isTool = type.hasPrefix("tool-") || type == "dynamic-tool"
        var part = Self.only(Self.parts[isTool ? "tool" : type] ?? ["type"], of: sent)
        for key in Self.words { part[key] = try part[key].map { try sealWords($0, in: sessionId) } }
        part["data"] = try part["data"].map { data in
            var data = Self.only(Self.steer, of: data)
            data["text"] = try data["text"].map { try sealWords($0, in: sessionId) }
            return data
        }
        part["approval"] = part["approval"].map { Self.only(Self.approval, of: $0) }
        part["input"] = try part["input"].map { try sealInput($0, in: sessionId) }
        for key in ["output", "errorText"] { part[key] = try part[key].map { try sealAnswer($0, in: sessionId) } }
        return part
    }

    private func sealWords(_ value: Any, in sessionId: String) throws -> Any {
        try (value as? String).map { try seal($0, in: sessionId) } ?? value
    }

    /// What a tool answered with every text in it sealed; its shape, numbers and flags stay.
    private func sealAnswer(_ value: Any, in sessionId: String, key: String? = nil) throws -> Any {
        if let text = value as? String {
            return try text.isEmpty || Self.shape.contains("\(key ?? ""):\(text)") ? text : seal(text, in: sessionId, key: key)
        }
        if let list = value as? [Any] { return try list.map { try sealAnswer($0, in: sessionId) } }
        guard var object = value as? [String: Any] else { return value }
        guard object.keys.allSatisfy(Self.isFieldName) else {
            let json = try JSONSerialization.data(withJSONObject: object, options: .withoutEscapingSlashes)
            return try seal(String(decoding: json, as: UTF8.self), in: sessionId, key: key)
        }
        for (key, one) in object { object[key] = try sealAnswer(one, in: sessionId, key: key) }
        return object
    }

    /// What a tool was given, sealed as its answer is; the ids and names the server needs stay.
    private func sealInput(_ value: Any, in sessionId: String) throws -> Any {
        let sealed = try sealAnswer(value, in: sessionId)
        guard let fields = value as? [String: Any], var input = sealed as? [String: Any] else { return sealed }
        let call = Self.wrapped.first { fields[$0[0]] != nil } ?? []
        for (key, one) in fields {
            if key == call.first {
                input[key] = try sealInput(one, in: sessionId)
            } else if Self.targets.contains(key) || call.contains(key), let id = one as? String, Self.isFieldName(id) {
                input[key] = id
            }
        }
        return input
    }

    /// Anything else as a key is text, such as a question an answer is kept under.
    private static func isFieldName(_ key: String) -> Bool {
        let name = key.utf8.dropFirst(key.hasPrefix("ai.nuphos/") ? 10 : 0)
        return (1...64).contains(name.count) && name.allSatisfy { isWord($0) || $0 == UInt8(ascii: "$") }
    }

    /// Every sealed string in `value` opened; a list's rows open as the conversation each one names. Without a
    /// conversation only titles and names open, and the rest stays as it is.
    func open(_ value: Any, in sessionId: String?) -> Any {
        guard sessionId != nil, var object = value as? [String: Any] else { return openAll(value, in: sessionId) }
        for (key, one) in object {
            if Self.rows.contains(key), let rows = one as? [Any] {
                object[key] = rows.map { openAll($0, in: ($0 as? [String: Any])?["sessionId"] as? String ?? sessionId) }
            } else {
                object[key] = openAll(one, in: sessionId, key: key)
            }
        }
        return object
    }

    private func openAll(_ value: Any, in sessionId: String?, key: String? = nil) -> Any {
        if let text = value as? String { return text.contains(Self.mark) ? openRuns(text, in: sessionId, key: key) : text }
        if let list = value as? [Any] { return list.map { openAll($0, in: sessionId) } }
        guard var object = value as? [String: Any] else { return value }
        for (key, one) in object { object[key] = openAll(one, in: sessionId, key: key) }
        return object
    }

    /// Envelopes come back to back, as a computer streams a reply, and anywhere in a string.
    private func openRuns(_ text: String, in sessionId: String?, key: String?) -> String {
        let bytes = Array(text.utf8)
        var out: [UInt8] = []
        var copied = 0
        var from = 0
        while let mark = Self.nextMark(in: bytes, from: from) {
            let chat = Self.chat(before: mark, in: bytes, from: copied)
            var run: [String] = []
            var end = mark
            if chat != nil || mark == 0 || !Self.isWord(bytes[mark - 1]) {
                while let one = Self.envelope(in: bytes, at: end) {
                    run.append(String(decoding: bytes[end..<one.end], as: UTF8.self))
                    end = one.end
                }
            }
            guard !run.isEmpty else { from = mark + Self.mark.utf8.count; continue }
            guard let id = chat?.id ?? sessionId, sessionId != nil || id == Self.name else { from = end; continue }
            let start = chat?.start ?? mark
            out += bytes[copied..<start]
            let opened = openRun(run, at: place(id, chat == nil ? key : nil))
            // A chat's post inside other text is fenced there, in a JSON string, so its words can leave neither.
            let fenced = chat != nil && !(start == 0 && end == bytes.count)
            out += (fenced ? Self.escaped(opened) : opened).utf8
            copied = end
            from = end
        }
        out += bytes[copied...]
        return String(decoding: out, as: UTF8.self)
    }

    private func openRun(_ run: [String], at place: TeamEnvelope.Place) -> String {
        do {
            return try Self.unmarked(run.map { one in
                try TeamEnvelope.open(one, at: place) { version in
                    guard let key = keys[version] else { throw NoKey() }
                    return key
                }
            }.joined())
        } catch is NoKey {
            return Self.unreadable + noKey
        } catch {
            return Self.unreadable + elsewhere
        }
    }

    private static func escaped(_ text: String) -> String {
        let safe = text.replacingOccurrences(of: "<", with: "&lt;")
        guard let json = try? JSONSerialization.data(withJSONObject: safe, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return "" }
        return String(decoding: json.dropFirst().dropLast(), as: UTF8.self)
    }

    /// The key versions `data` was sealed under; none when nothing in it is sealed.
    static func versions(in data: Data) -> Set<Int> {
        guard data.range(of: Data(mark.utf8)) != nil else { return [] }
        let bytes = Array(data)
        var found: Set<Int> = []
        var from = 0
        while let at = nextMark(in: bytes, from: from) {
            guard let one = envelope(in: bytes, at: at) else { from = at + mark.utf8.count; continue }
            found.insert(one.version)
            from = one.end
        }
        return found
    }

    // MARK: - Finding envelopes. By hand: a long reply is thousands of them in one string.

    private static func isWord(_ byte: UInt8) -> Bool {
        switch byte {
        case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "0")...UInt8(ascii: "9"),
             UInt8(ascii: "_"), UInt8(ascii: "-"): true
        default: false
        }
    }

    private static func has(_ text: StaticString, in bytes: [UInt8], at: Int) -> Bool {
        guard at >= 0, at + text.utf8CodeUnitCount <= bytes.count else { return false }
        for offset in 0..<text.utf8CodeUnitCount where bytes[at + offset] != text.utf8Start[offset] { return false }
        return true
    }

    private static func nextMark(in bytes: [UInt8], from: Int) -> Int? {
        var at = from
        while at < bytes.count {
            if bytes[at] == UInt8(ascii: "e"), has("e2e1.", in: bytes, at: at) { return at }
            at += 1
        }
        return nil
    }

    /// The envelope that starts at `start`; it ends where the next one starts, or at the first byte that is no base64url.
    private static func envelope(in bytes: [UInt8], at start: Int) -> (version: Int, end: Int)? {
        guard has("e2e1.", in: bytes, at: start) else { return nil }
        var at = start + 5
        var version = 0
        while at < bytes.count, at < start + 9, (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(bytes[at]) {
            version = version * 10 + Int(bytes[at] - UInt8(ascii: "0"))
            if version == 0 { return nil }
            at += 1
        }
        guard version > 0, at < bytes.count, bytes[at] == UInt8(ascii: ".") else { return nil }
        at += 1
        // Salt, nonce and tag alone are 59 characters.
        let least = at + 59
        while at < bytes.count, isWord(bytes[at]) {
            if at >= least, bytes[at] == UInt8(ascii: "e"), has("e2e1.", in: bytes, at: at) { break }
            at += 1
        }
        return at >= least ? (version, at) : nil
    }

    /// A chat's post in another conversation follows the chat it is sealed for: `sealed-for:<id>:`.
    private static func chat(before mark: Int, in bytes: [UInt8], from: Int) -> (id: String, start: Int)? {
        guard mark > from, bytes[mark - 1] == UInt8(ascii: ":") else { return nil }
        var id = mark - 1
        while id > from, isWord(bytes[id - 1]) { id -= 1 }
        let start = id - 11
        guard id < mark - 1, start >= from, has("sealed-for:", in: bytes, at: start) else { return nil }
        return (String(decoding: bytes[id..<(mark - 1)], as: UTF8.self), start)
    }
}
