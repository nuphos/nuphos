import Foundation

/// One stretch of a live voice call: a short-lived Gemini Live token minted by the backend (#7168).
struct LiveVoiceGrant: Decodable, Equatable, Sendable {
    let callId: String
    let token: String
    let websocketUrl: String
    let model: String
    let expiresAt: String
    let remainingSeconds: Int?
}

/// This month's live voice availability and use for a team (`GET /teams/:teamId/voice-usage`).
struct LiveVoiceUsage: Decodable, Equatable, Sendable {
    let available: Bool
    let subscribed: Bool
    let usedSeconds: Int
    let limitSeconds: Int?
    let resetsAt: String
    let billingUrl: String?
}

/// Structured error returned by the live voice backend routes.
struct LiveVoiceAPIError: Error, LocalizedError, Equatable, Sendable {
    let code: String?
    let message: String
    let statusCode: Int

    var errorDescription: String? { message }
    var isSubscriptionRequired: Bool { code == "subscription_required" }
    var isMinutesExhausted: Bool { code == "voice_minutes_exhausted" }
    var isCallTooLong: Bool { code == "voice_call_too_long" }
    var isBotUnavailable: Bool { code == "bot_unavailable" }
    var isUnsupported: Bool { code == "voice_call_unsupported" }
    var isUnavailable: Bool { code == "voice_unavailable" }
}

/// A tool call emitted by the Gemini Live model (specifically `ask_nuphos`).
struct LiveVoiceFunctionCall: Equatable, Sendable {
    let id: String
    let name: String
    let args: [String: JSONValue]
}

/// A tool response sent back to the Gemini Live model.
struct LiveVoiceFunctionResponse: Equatable, Sendable {
    let id: String
    let name: String
    let response: [String: JSONValue]
    var scheduling: String? = nil
    var willContinue: Bool? = nil
}

/// Flattened events decoded from one Gemini Live server frame.
enum LiveVoiceEvent: Equatable, Sendable {
    enum Speaker: Equatable, Sendable { case caller, model }

    case ready
    case audio(Data)
    case interrupted
    case turnComplete
    case transcript(speaker: Speaker, text: String)
    case toolCall([LiveVoiceFunctionCall])
    case toolCancel([String])
    case resumable(String)
    case goAway
    case usage([String: Double])
}

/// Pure protocol helpers for Gemini Live voice calls (16 kHz PCM input, 24 kHz PCM output).
enum LiveVoiceProtocol {
    nonisolated static let inputSampleRate: Double = 16_000
    nonisolated static let outputSampleRate: Double = 24_000
    static let spokenCharLimit = 1_800
    static let renewLeadSeconds: TimeInterval = 20

    /// Appends `access_token` query parameter to the token's websocket URL.
    static func socketURL(for grant: LiveVoiceGrant) -> URL? {
        guard var components = URLComponents(string: grant.websocketUrl) else { return nil }
        var items = components.queryItems ?? []
        items.append(URLQueryItem(name: "access_token", value: grant.token))
        components.queryItems = items
        return components.url
    }

    /// First message on a Live connection; the minted token locks all fields except resumption.
    static func setupMessage(model: String, resumptionHandle: String? = nil) -> String {
        var resumption: [String: Any] = [:]
        if let resumptionHandle, !resumptionHandle.isEmpty {
            resumption["handle"] = resumptionHandle
        }
        return encodeJSON(["setup": ["model": model, "sessionResumption": resumption]])
    }

    /// One chunk of 16-bit little-endian 16 kHz mono PCM microphone audio.
    static func audioMessage(pcmData: Data) -> String {
        encodeJSON([
            "realtimeInput": [
                "audio": [
                    "data": pcmData.base64EncodedString(),
                    "mimeType": "audio/pcm;rate=\(Int(inputSampleRate))",
                ]
            ]
        ])
    }

    /// Tool responses for `ask_nuphos` calls.
    static func toolResponseMessage(_ responses: [LiveVoiceFunctionResponse]) -> String {
        let encoded: [[String: Any]] = responses.map { item in
            var dict: [String: Any] = [
                "id": item.id,
                "name": item.name,
                "response": toFoundation(item.response),
            ]
            if let scheduling = item.scheduling { dict["scheduling"] = scheduling }
            if let willContinue = item.willContinue { dict["willContinue"] = willContinue }
            return dict
        }
        return encodeJSON(["toolResponse": ["functionResponses": encoded]])
    }

    /// Parses one Gemini Live server frame (text or binary JSON) into ordered events.
    static func parseEvents(from text: String) -> [LiveVoiceEvent] {
        parseEvents(from: Data(text.utf8))
    }

    static func parseEvents(from data: Data) -> [LiveVoiceEvent] {
        guard let root = try? JSONDecoder().decode(JSONValue.self, from: data),
              case .object(let message) = root else { return [] }

        var events: [LiveVoiceEvent] = []
        if message["setupComplete"] != nil {
            events.append(.ready)
        }

        if let content = message["serverContent"]?.objectValue {
            if let text = content["inputTranscription"]?["text"]?.stringValue, !text.isEmpty {
                events.append(.transcript(speaker: .caller, text: text))
            }
            if let parts = content["modelTurn"]?["parts"]?.arrayValue {
                for part in parts {
                    guard let inline = part["inlineData"]?.objectValue,
                          let mime = inline["mimeType"]?.stringValue,
                          mime.hasPrefix("audio/pcm"),
                          let b64 = inline["data"]?.stringValue,
                          let pcm = Data(base64Encoded: b64),
                          !pcm.isEmpty else { continue }
                    events.append(.audio(pcm))
                }
            }
            if let text = content["outputTranscription"]?["text"]?.stringValue, !text.isEmpty {
                events.append(.transcript(speaker: .model, text: text))
            }
            if content["interrupted"]?.boolValue == true {
                events.append(.interrupted)
            }
            if content["turnComplete"]?.boolValue == true {
                events.append(.turnComplete)
            }
        }

        if let functionCalls = message["toolCall"]?["functionCalls"]?.arrayValue {
            let calls: [LiveVoiceFunctionCall] = functionCalls.compactMap { entry in
                guard let id = entry["id"]?.stringValue, !id.isEmpty,
                      let name = entry["name"]?.stringValue, !name.isEmpty else { return nil }
                return LiveVoiceFunctionCall(id: id, name: name, args: entry["args"]?.objectValue ?? [:])
            }
            if !calls.isEmpty { events.append(.toolCall(calls)) }
        }

        if let ids = message["toolCallCancellation"]?["ids"]?.arrayValue {
            let list = ids.compactMap(\.stringValue).filter { !$0.isEmpty }
            if !list.isEmpty { events.append(.toolCancel(list)) }
        }

        if let update = message["sessionResumptionUpdate"]?.objectValue,
           update["resumable"]?.boolValue == true,
           let handle = update["newHandle"]?.stringValue, !handle.isEmpty {
            events.append(.resumable(handle))
        }

        if message["goAway"] != nil {
            events.append(.goAway)
        }

        if let usageObj = message["usageMetadata"]?.objectValue {
            var usage: [String: Double] = [:]
            for (key, value) in usageObj {
                if let number = value.numberValue, number.isFinite {
                    usage[key] = number
                }
            }
            if !usage.isEmpty { events.append(.usage(usage)) }
        }

        return events
    }

    /// Parses a backend error payload into a typed `LiveVoiceAPIError`.
    static func parseError(data: Data, statusCode: Int) -> LiveVoiceAPIError {
        let json = try? JSONDecoder().decode(JSONValue.self, from: data)
        let err = json?["error"]
        let code = err?["code"]?.stringValue
        let message = err?["message"]?.stringValue
            ?? String(localized: "The voice call couldn't be connected. Try again.")
        return LiveVoiceAPIError(code: code, message: message, statusCode: statusCode)
    }

    /// Converts Markdown into concise plain text suitable for the voice model to read aloud,
    /// leaving code blocks and long content to the chat transcript.
    static func spokenText(from markdown: String, limit: Int = spokenCharLimit) -> String {
        var text = markdown
        text = replace(text, pattern: #"```[\s\S]*?```"#, with: " (code in the chat) ")
        text = replace(text, pattern: #"!\[[^\]]*\]\([^)]*\)"#, with: "")
        text = replace(text, pattern: #"\]\([^)]*\)"#, with: "")

        let separatorLine = try? NSRegularExpression(pattern: #"^[\s:|-]+$"#)
        let linePrefix = try? NSRegularExpression(pattern: #"^ *(?:[-*+>]|#+) "#)
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).compactMap { raw -> String? in
            let line = String(raw)
            if line.contains("|"), let separatorLine,
               separatorLine.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil {
                return nil
            }
            guard let linePrefix else { return line }
            return linePrefix.stringByReplacingMatches(
                in: line,
                range: NSRange(line.startIndex..., in: line),
                withTemplate: ""
            )
        }

        var plain = lines.joined(separator: "\n")
        plain = replace(plain, pattern: #"[*`|\[\]]"#, with: " ")
        plain = replace(plain, pattern: #"\s+"#, with: " ")
        plain = plain.trimmingCharacters(in: .whitespacesAndNewlines)

        guard plain.count > limit else { return plain }
        let cut = String(plain.prefix(limit))
        var bestEnd: String.Index?
        for stop in [". ", "? ", "! ", "。"] {
            if let range = cut.range(of: stop, options: .backwards) {
                let candidate = cut.index(after: range.lowerBound)
                if bestEnd == nil || candidate > bestEnd! { bestEnd = candidate }
            }
        }
        if let bestEnd, cut.distance(from: cut.startIndex, to: bestEnd) > limit / 2 {
            return String(cut[..<bestEnd]) + " …"
        }
        return cut + " …"
    }

    /// Parses an ISO-8601 timestamp (with or without fractional seconds).
    static func parseDate(_ iso: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFraction.date(from: iso) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: iso)
    }

    private static func replace(_ input: String, pattern: String, with template: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return input }
        return regex.stringByReplacingMatches(
            in: input,
            range: NSRange(input.startIndex..., in: input),
            withTemplate: template
        )
    }

    private static func encodeJSON(_ object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]),
              let string = String(data: data, encoding: .utf8) else { return "{}" }
        return string
    }

    private static func toFoundation(_ value: JSONValue) -> Any {
        switch value {
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): return a.map { toFoundation($0) }
        case .object(let o): return o.mapValues { toFoundation($0) }
        }
    }

    private static func toFoundation(_ object: [String: JSONValue]) -> [String: Any] {
        object.mapValues { toFoundation($0) }
    }
}
