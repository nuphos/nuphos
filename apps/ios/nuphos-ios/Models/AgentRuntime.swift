import Foundation

/// One agent a team can start conversations on
/// (`GET /teams/:id/agent-runtimes`): a Cloud runtime, or one of the
/// signed-in user's own computers (`kind == "local"`).
struct RuntimeInstance: Codable, Identifiable, Equatable, Hashable, Sendable {
    /// Preserve a future provider identifier instead of rejecting the whole runtime catalog.
    struct Provider: RawRepresentable, Codable, Hashable, Sendable {
        let rawValue: String
        init(rawValue: String) { self.rawValue = rawValue }
        init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
        func encode(to encoder: Encoder) throws {
            var container = encoder.singleValueContainer()
            try container.encode(rawValue)
        }
        static let claudeCode = Self(rawValue: "claude-code")
        static let codex = Self(rawValue: "codex")
        static let grok = Self(rawValue: "grok")
        static let antigravity = Self(rawValue: "antigravity")
        static let opencode = Self(rawValue: "opencode")
        static let hermes = Self(rawValue: "hermes")
        static let dsh = Self(rawValue: "dsh")
        static let pi = Self(rawValue: "pi")
        static let cursor = Self(rawValue: "cursor")
        static let codebuddy = Self(rawValue: "codebuddy")
        static let minimax = Self(rawValue: "minimax")
        static let copilot = Self(rawValue: "copilot")
        static let omp = Self(rawValue: "omp")
        /// The program a computer's owner sets as its Custom ACP runtime.
        static let custom = Self(rawValue: "custom")
    }
    enum Status: String, Codable, Sendable { case active, disabled }

    struct Local: Codable, Equatable, Hashable, Sendable {
        struct Box: Codable, Equatable, Hashable, Sendable {
            let provider: String
        }

        let ownerUserId: String
        let deviceId: String
        let deviceLabel: String
        /// The runtime's own name; absent while it goes by its provider's.
        var agentLabel: String? = nil
        /// Whether its computer is connected now; nil from older backends.
        var online: Bool? = nil
        /// Why its agent cannot run, as the computer or Nuphos says it.
        var probeError: String? = nil
        /// Set when the computer is connected but the agent is not available on it, so it is not offline.
        var unavailableReason: String? { online == false && probeError?.allSatisfy(\.isWhitespace) == false ? probeError : nil }
        /// The owner's own CLI sign-in; nil when their computer cannot tell.
        let signedIn: Bool?
        /// Present when it is a teammate's own computer shared with this person.
        var shared: Shared? = nil
        /// Set for an added runtime beyond the computer's default one of its provider.
        var instanceId: String? = nil
        /// Set when this computer is a hosted computer (`instabox` / `k8s`).
        var box: Box? = nil
    }

    /// How a teammate shares their computer: `approve` asks them before each conversation runs.
    struct Shared: Codable, Equatable, Hashable, Sendable {
        let level: String
    }

    enum Tier: CaseIterable, Hashable {
        case myComputers, cloud

        var title: String {
            switch self {
            case .myComputers: String(localized: "My computers")
            case .cloud: String(localized: "Cloud")
            }
        }
    }

    let id: String
    let provider: Provider
    let label: String
    let status: Status
    let kind: String?
    let local: Local?

    /// iOS never runs an agent itself, so every local agent is on another computer.
    var tier: Tier { kind == "local" || local != nil ? .myComputers : .cloud }

    var isSelectable: Bool { status == .active && local?.signedIn != false }

    /// A local agent runs on its owner's own computer (`local_<user>_<device>`).
    /// Read from the id, so it holds while that computer is offline.
    static func isLocalAgent(_ runtimeId: String?) -> Bool { runtimeId?.hasPrefix("local_") == true }

    /// Who signs this agent in when the viewer can't, as the backend decides: a
    /// computer's agent those who manage that computer, a team's agent an
    /// administrator. Nil when the viewer can sign it in themselves. The computer is
    /// read as the Runtimes page reads it, from `devices` (nil until they load): one
    /// not listed yet, the viewer does not manage.
    static func signInAsk(_ runtimeId: String?, runtimes: [RuntimeInstance], devices: [AgentDevice]?, isAdministrator: Bool) -> String? {
        guard let runtimeId else { return nil }
        let local = isLocalAgent(runtimeId)
        let deviceId = runtimes.first { $0.id == runtimeId }?.local?.deviceId
        let device = devices?.first { $0.deviceId == deviceId }
        if SelectorBox.canSignIn(local: local, device: device, administrator: isAdministrator) { return nil }
        return local ? String(localized: "Ask owner") : String(localized: "Ask an administrator")
    }

    /// The signed-out computer's agent whose chat reads the devices `signInAsk` decides from: a chat
    /// opened straight from a push or the Inbox has not read them on another page. Nil otherwise.
    static func devicesToRead(_ runtimeId: String?, runtimes: [RuntimeInstance], error: String?) -> String? {
        guard isLocalAgent(runtimeId) else { return nil }
        let signedOut = runtimes.first { $0.id == runtimeId }?.local?.signedIn == false
            || error == AgentChatAPI.Conflict.runtimeLoginRequired.errorDescription
        return signedOut ? runtimeId : nil
    }

    var providerName: String { Provider.name(provider.rawValue) }

    /// Picker sections in display order; empty ones are left out.
    static func grouped(_ runtimes: [RuntimeInstance]) -> [(tier: Tier, runtimes: [RuntimeInstance])] {
        Tier.allCases.compactMap { tier in
            let members = runtimes.filter { $0.tier == tier }
            return members.isEmpty ? nil : (tier, members)
        }
    }

    /// With no saved choice, a new conversation starts on a usable Cloud agent.
    static func defaultPick(_ runtimes: [RuntimeInstance]) -> RuntimeInstance? {
        runtimes.first { $0.tier == .cloud && $0.isSelectable } ?? runtimes.first(where: \.isSelectable)
    }
}

extension RuntimeInstance.Provider {
    /// Asset catalog mark: Claude's for Claude Code, OpenAI's for Codex. None until the provider is known.
    static func logo(_ raw: String?) -> String? {
        raw == "custom" ? "lucide-terminal" : BotAvatars.runtimeLogo(raw)
    }

    /// Provider and instance are separate identities, even when an instance has a custom name.
    static func detail(_ raw: String?, instance: String?) -> String {
        let provider = name(raw)
        guard let instance, !instance.isEmpty, instance != provider else { return provider }
        return "\(provider) · \(instance)"
    }

    static func name(_ raw: String?) -> String {
        switch raw {
        case "codex": "Codex"
        case "claude-code": "Claude Code"
        case "grok": "Grok Build"
        case "antigravity": "Antigravity"
        case "opencode": "OpenCode"
        case "hermes": "Hermes Agent"
        case "dsh": "DeepSeek Harness"
        case "pi": "Pi"
        case "cursor": "Cursor"
        case "codebuddy": "CodeBuddy"
        case "minimax": "MiniMax Code"
        case "copilot": "GitHub Copilot"
        case "omp": "Oh My Pi"
        case "custom": "Custom ACP"
        case "nuphos": "Nuphos"
        default: raw?.isEmpty == false ? String(localized: "Unknown runtime") : String(localized: "Runtime")
        }
    }
}

/// Provider usage for one agent (`GET /teams/:id/agent-runtimes/quota`).
struct RuntimeQuota: Decodable, Sendable {
    struct Window: Decodable, Sendable {
        var id: String?
        let label: String
        let usedPercent: Double
        let resetsAt: Date?

        /// What is left of the window, floored so it never promises more than there is.
        var leftPercent: Int { min(100, max(0, Int((100 - usedPercent).rounded(.down)))) }

        /// Used up, at the threshold Desktop uses: under 100% used still has some left,
        /// even when `leftPercent` floors it to 0.
        var isExhausted: Bool { usedPercent >= 100 }

        /// What it is metered for, as Desktop's `windowScope` reads it: "Gemini" in
        /// "Gemini · 5-hour"; nil for the whole account.
        var scope: String? {
            guard label != "Rolling window" else { return nil }
            return label.components(separatedBy: " · ").first {
                $0 != "Weekly" && $0.range(of: "^[0-9]+-hour$", options: .regularExpression) == nil
            }
        }
    }

    /// "resets in 2d 5h", "resets in 3h 20m" or "resets in 12m"; nil when the reset is
    /// unknown or past. Every usage bar and usage-limit notice says it this way, as on Desktop.
    static func resetsIn(_ date: Date?, now: Date = .now) -> String? {
        guard let (days, hours, minutes) = untilReset(date, now: now) else { return nil }
        if days > 0 { return String(localized: "resets in \(days)d \(hours)h") }
        if hours > 0 { return String(localized: "resets in \(hours)h \(minutes)m") }
        return String(localized: "resets in \(minutes)m")
    }

    /// The same time on its own, "2d 5h", "3h 20m" or "12m", for a sentence that
    /// says the reset its own way; nil when the reset is unknown or past.
    static func resetsDuration(_ date: Date?, now: Date = .now) -> String? {
        guard let (days, hours, minutes) = untilReset(date, now: now) else { return nil }
        if days > 0 { return String(localized: "\(days)d \(hours)h") }
        if hours > 0 { return String(localized: "\(hours)h \(minutes)m") }
        return String(localized: "\(minutes)m")
    }

    /// Whole minutes to the reset, rounded up so under a minute still reads as one.
    private static func untilReset(_ date: Date?, now: Date) -> (days: Int, hours: Int, minutes: Int)? {
        guard let date, date > now else { return nil }
        let total = Int((date.timeIntervalSince(now) / 60).rounded(.up))
        return (total / 1440, total % 1440 / 60, total % 60)
    }

    /// The widest a reset reads, under a day and past one, for a column that fits any of them.
    static var widestResets: [String] {
        let now = Date(timeIntervalSince1970: 0)
        let minutes: [Double] = [1439, 43_140] // 23h 59m, 29d 23h
        return minutes.compactMap { (minutes: Double) -> String? in resetsIn(now.addingTimeInterval(minutes * 60), now: now) }
    }

    let runtimeId: String
    let available: Bool
    /// Why there are no figures, in the agent's own words.
    let reason: String?
    private(set) var windows: [Window]
    /// The agent it is read from; nil from a backend that does not say.
    var provider: String?

    /// A new account's first Box comes with free credit for one model, which its OpenCode uses
    /// until the person picks a model of their own (Desktop's `creditNotice`).
    static let giftModel = "openrouter/deepseek/deepseek-v4.1-flash"
    static let freeCreditWindow = "free_credit"

    var reportsFreeCredit: Bool { windows.contains { $0.id == Self.freeCreditWindow } }

    /// The usage as the agent's model spends it: a runtime off the gift model no longer spends
    /// the free credit, so an empty one says nothing about it. An unknown model drops it too.
    func spent(by model: String?) -> RuntimeQuota {
        guard let model, model == Self.giftModel || model.hasPrefix("\(Self.giftModel)/") else {
            var quota = self
            quota.windows.removeAll { $0.id == Self.freeCreditWindow }
            return quota
        }
        return self
    }

    var needsSignIn: Bool { !available && reason == "Sign in required" }

    /// The usage `model` draws on, as Desktop's `modelQuota` has it: Antigravity meters Gemini apart
    /// from Claude and GPT, whose windows are the `3p-` ones. A model of neither, or none, keeps every window.
    func forModel(_ model: String?) -> RuntimeQuota {
        let model = model?.lowercased() ?? ""
        let gemini = model.contains("gemini"), thirdParty = model.contains("claude") || model.contains("gpt")
        guard provider == RuntimeInstance.Provider.antigravity.rawValue, gemini != thirdParty else { return self }
        var quota = self
        quota.windows.removeAll { ($0.id?.hasPrefix("3p-") == true) != thirdParty }
        return quota
    }

    /// The usage in a list of runtimes, where no model applies, as Desktop's `pickerQuotaRow` has it:
    /// the model family with the most left, since another one running out does not stop the runtime.
    var withMostLeft: RuntimeQuota {
        ["gemini", "claude"].map(forModel).filter { $0.tightest != nil }
            .min { $0.tightest!.usedPercent < $1.tightest!.usedPercent } ?? self
    }

    /// The window closest to running out decides what the row says.
    var tightest: Window? { available ? windows.max { $0.usedPercent < $1.usedPercent } : nil }

    /// Which model family `tightest` is about, on a runtime that meters each on its own. Nil on
    /// every other runtime.
    var tightestFamily: String? {
        provider == RuntimeInstance.Provider.antigravity.rawValue ? tightest?.scope : nil
    }

    /// `resetsIn` or `resetsDuration` with its time, "2h 12m", kept on one line: no-break spaces, and
    /// word joiners for the languages that wrap between any two characters. The words around it wrap as usual.
    static func keepingTimeWhole(_ reset: String) -> String {
        // From the first number through the last one's unit, which Chinese, Japanese and Korean run into the next word.
        let time = #"\d(.*\d)?\s*(小時|小时|時間|시간|分鐘|分钟|[\p{Han}\p{Hangul}]|\S+)"#
        guard let range = reset.range(of: time, options: .regularExpression) else { return reset }
        let whole = reset[range].map { $0 == " " ? "\u{A0}" : String($0) }.joined(separator: "\u{2060}")
        return reset.replacingCharacters(in: range, with: whole)
    }
}

/// Model / effort / fast controls the runtime exposes for one conversation
/// (`GET|PATCH /agent/conversations/:id/model-config`).
struct SessionConfigState: Codable, Equatable, Sendable {
    enum Status: String, Codable, Sendable { case ready, busy, dormant, unsupported, offline }

    struct Option: Codable, Equatable, Identifiable, Sendable {
        enum Kind: String, Codable, Sendable { case model, effort, fast }
        struct Choice: Codable, Equatable, Identifiable, Sendable {
            let value: String
            let name: String
            let description: String?
            var id: String { value }
        }

        let id: String
        let name: String
        let kind: Kind
        let description: String?
        let currentValue: String
        let options: [Choice]

        /// What a person can pick: the runtime's own "default" entries are not choices, except for fast.
        var choices: [Choice] {
            options.filter { kind == .fast || ($0.value.lowercased() != "default" && !["default", "default model", "agent default", "runtime default"].contains($0.name.lowercased())) }
        }

        var currentLabel: String {
            let choice = options.first { $0.value == currentValue }
            if kind == .model && (currentValue.lowercased() == "default" || ["default", "default model", "agent default", "runtime default"].contains(choice?.name.lowercased() ?? "")) {
                return options.first { candidate in
                    candidate.value.lowercased() != "default" && candidate.name.lowercased() != "default" &&
                    choice?.description?.localizedCaseInsensitiveContains(candidate.name) == true
                }?.name ?? String(localized: "Model")
            }
            return choice?.name ?? currentValue
        }
    }

    let status: Status
    let options: [Option]

    func retainingOptions(from previous: SessionConfigState?) -> SessionConfigState {
        options.isEmpty && ![.ready, .unsupported].contains(status)
            ? .init(status: status, options: previous?.options ?? []) : self
    }

    /// Latest selection per control; apply model first, then only still-valid controls.
    func nextSelection(in pending: inout [String: String], streaming: Bool) -> (id: String, value: String)? {
        guard !streaming, [.ready, .dormant].contains(status) else { return nil }
        let ids = [model?.id].compactMap { $0 } + pending.keys.sorted().filter { $0 != model?.id }
        for id in ids {
            guard let value = pending.removeValue(forKey: id) else { continue }
            if options.contains(where: { $0.id == id && $0.options.contains(where: { $0.value == value }) }) {
                return (id, value)
            }
        }
        return nil
    }

    var model: Option? { options.first { $0.kind == .model } }
    /// A started conversation offers fast with no value until its session confirms one.
    var isFast: Bool { options.contains { $0.kind == .fast && !["", "off"].contains($0.currentValue) } }

    /// Writes restore a dormant session, so its remembered settings stay editable.
    var isEditable: Bool { [.ready, .busy, .dormant].contains(status) && !options.isEmpty }

    /// Show the model whenever one is known; "unavailable" means the agent is offline.
    var modelTitle: String {
        if let model, !model.currentValue.isEmpty { return model.currentLabel }
        return status == .offline ? String(localized: "Model unavailable") : String(localized: "Model")
    }

    var hint: String? {
        switch status {
        case .busy: "Changes apply after this reply."
        case .dormant: options.isEmpty ? "Send a message to start this task before changing model settings." : nil
        case .offline: "This runtime is offline. Model settings return when it reconnects."
        case .ready, .unsupported: nil
        }
    }
}

/// `GET /teams/:id/favorites` — the desktop sidebar's pinned entries. Chats
/// are pinned under the key `agent-session:<sessionId>`.
struct SidebarFavorites: Codable, Equatable, Sendable {
    struct Entry: Codable, Equatable, Sendable {
        var label: String
        var key: String?
        var href: String?

        static let sessionPrefix = "agent-session:"

        /// The pinned chat, whichever identity it was pinned under: an
        /// `agent-session:` key, or the `/teams/<team>/agent/<session>` href
        /// Desktop pins a chat row by.
        var sessionId: String? {
            if let key, key.hasPrefix(Self.sessionPrefix) {
                let id = String(key.dropFirst(Self.sessionPrefix.count))
                return id.isEmpty ? nil : id
            }
            guard let href, let path = URLComponents(string: href)?.percentEncodedPath else { return nil }
            let parts = path.split(separator: "/", omittingEmptySubsequences: false)
            guard parts.count == 5, parts[0].isEmpty, parts[1] == "teams", !parts[2].isEmpty, parts[3] == "agent",
                  let id = parts[4].removingPercentEncoding, !id.isEmpty else { return nil }
            return id
        }
    }

    var entries: [Entry]
    var revision: Int
}

