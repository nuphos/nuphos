import Foundation

/// The runtimes a computer can run itself, in the order its New runtime menu offers
/// them, and what choosing one does. Desktop's `LOCAL_AGENT_PROVIDERS` and
/// `agentsToSignIn` are the same list and the same rule; team runtimes can run more.
enum NewRuntime {
    static let providers: [RuntimeInstance.Provider] = [
        .claudeCode, .codex, .grok, .antigravity, .opencode, .dsh, .hermes, .pi, .cursor, .codebuddy, .minimax, .copilot, .omp,
    ]

    /// The providers a computer on `platform` can run: a Windows one leaves out those that
    /// run on macOS and Linux only, as Desktop's `WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS` does.
    static func providers(on platform: String?) -> [RuntimeInstance.Provider] {
        guard platform == "win32" else { return providers }
        return providers.filter { ![.cursor, .codebuddy, .minimax, .copilot].contains($0) }
    }

    /// The runtimes a new Box lists, in this same order, so one that joins later
    /// never moves the rows already shown. Ties keep a fixed order by id.
    static func ordered(_ runtimes: [RuntimeInstance]) -> [RuntimeInstance] {
        let rank = { (runtime: RuntimeInstance) in providers.firstIndex(of: runtime.provider) ?? providers.count }
        return runtimes.sorted { (rank($0), $0.id) < (rank($1), $1.id) }
    }

    /// Still a preview, as Desktop marks them.
    static let previews: Set<RuntimeInstance.Provider> = [.dsh, .pi, .cursor, .codebuddy, .minimax, .copilot, .omp]

    /// What New runtime does for one provider.
    enum Action: Hashable {
        /// Add a runtime, then sign it in.
        case create
        /// Sign in the runtime of that provider this computer already has, by its runtime id.
        case signIn(String)
    }

    /// Sign in this computer's signed-out runtimes of that provider first, each of them, as a
    /// signed-out one is listed nowhere else. A lapsed sign-in so never turns into a second
    /// runtime; with none, add one, which has the computer install the CLI it is missing. An older host is the backend's to refuse: the runtimes
    /// a computer lists say nothing about what its host can do.
    static func actions(_ runtimes: [RuntimeInstance], _ provider: RuntimeInstance.Provider) -> [Action] {
        let idle = runtimes.filter { $0.provider == provider && $0.local?.signedIn != true }
        return idle.isEmpty ? [.create] : idle.map { .signIn($0.id) }
    }
}
