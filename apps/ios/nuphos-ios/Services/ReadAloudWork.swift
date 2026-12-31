import Foundation

/// Read aloud's blocking system calls, run off the main thread (#6007): the
/// list of voices, which can take minutes to load the first time on a
/// simulator, turning the audio session on and off, and the synthesizer. They run one at a
/// time on their own serial queue, not in Swift's shared thread pool, whose
/// few threads a handful of stuck lookups would hold up for the whole app.
/// Calls run in the order they were asked for, so turning the session off
/// after a stop always follows a turn-on asked for before it.
nonisolated final class ReadAloudWork<Voice>: @unchecked Sendable {
    private let queue = DispatchQueue(label: "ai.nuphos.ios.read-aloud", qos: .userInitiated)
    private let findVoice: @Sendable (String) -> Voice?
    private let setActive: @Sendable (Bool) -> Void
    private let loadVoices: @Sendable () -> Void

    init(findVoice: @escaping @Sendable (String) -> Voice?, setActive: @escaping @Sendable (Bool) -> Void,
         loadVoices: @escaping @Sendable () -> Void = {}) {
        self.findVoice = findVoice
        self.setActive = setActive
        self.loadVoices = loadVoices
    }

    /// Loads the list of voices ahead of the first read, so a reply asked for
    /// later finds it ready; a read asked for meanwhile waits behind it.
    func warmUp() {
        queue.async { [self] in loadVoices() }
    }

    /// What a read gets back: the voice, nil when none is installed, or
    /// `timedOut` when the voices did not load within the bound.
    enum Answer { case voice(Voice?), timedOut }

    /// Finds the voice for the language and, when there is one, turns the
    /// session on; then hands the answer to `done` on the main thread, once.
    /// If the lookup takes longer than `bound`, `done` gets `.timedOut`
    /// instead and the session is left off when the lookup ends.
    /// The returned cancellation wins only before a lookup takes the session.
    /// A call need not wait for a cancelled, potentially slow, voice lookup.
    @discardableResult
    func prepare(_ language: String, bound: TimeInterval = .infinity,
                 done: @escaping @MainActor @Sendable (Answer) -> Void) -> @Sendable () -> Bool {
        let race = Race()
        queue.async { [self] in
            let found = Found(voice: findVoice(language))
            guard race.claim(.lookup) else { return }
            if found.voice != nil { setActive(true) }
            DispatchQueue.main.async { MainActor.assumeIsolated { done(.voice(found.voice)) } }
        }
        if bound.isFinite {
            DispatchQueue.main.asyncAfter(deadline: .now() + bound) {
                guard race.claim(.bound) else { return }
                MainActor.assumeIsolated { done(.timedOut) }
            }
        }
        return { race.claim(.cancelled) }
    }

    /// Runs other work with the synthesizer, such as making it, speaking or
    /// stopping, in order with the lookups and the session's turns.
    func run(_ body: @escaping @Sendable () -> Void) {
        queue.async(execute: body)
    }

    /// Turns the session off once everything asked for before it is done.
    func deactivate() {
        queue.async { [self] in setActive(false) }
    }

    private struct Found: @unchecked Sendable { let voice: Voice? }

    /// Only one of lookup, timeout or cancellation can claim the read.
    private final class Race: @unchecked Sendable {
        enum Side { case lookup, bound, cancelled }
        private let lock = NSLock()
        private var winner: Side?
        func claim(_ side: Side) -> Bool {
            lock.withLock {
                if winner != nil { return false }
                winner = side
                return true
            }
        }
    }
}
