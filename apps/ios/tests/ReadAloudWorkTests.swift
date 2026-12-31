import Foundation

nonisolated(unsafe) private var failures = 0

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); failures += 1 }
}

/// What the fake voice lookup and audio session did, in order.
nonisolated private final class Log: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String] = []
    private var running = 0
    private(set) var mostAtOnce = 0

    func add(_ entry: String) { lock.withLock { entries.append(entry) } }
    var all: [String] { lock.withLock { entries } }
    func begin() { lock.withLock { running += 1; mostAtOnce = max(mostAtOnce, running) } }
    func end() { lock.withLock { running -= 1 } }
}

/// A lookup that finds a voice for every language but "none", and can be
/// held until the test lets it go.
private func work(_ log: Log, gate: DispatchSemaphore? = nil, loadGate: DispatchSemaphore? = nil) -> ReadAloudWork<String> {
    ReadAloudWork(
        findVoice: { language in
            log.begin()
            defer { log.end() }
            log.add("find \(language)")
            gate?.wait()
            Thread.sleep(forTimeInterval: 0.02)
            return language == "none" ? nil : "voice \(language)"
        },
        setActive: { log.add($0 ? "on" : "off") },
        loadVoices: {
            log.add(Thread.isMainThread ? "load on main" : "load")
            loadGate?.wait()
        }
    )
}

extension ReadAloudWork where Voice == String {
    /// A read with no bound: the voice, or nil when there is none.
    func find(_ language: String, done: @escaping @MainActor @Sendable (String?) -> Void) {
        prepare(language) { answer in
            if case .voice(let voice) = answer { done(voice) } else { done("timed out") }
        }
    }
}

/// Read aloud's slow calls off the main thread, in order (#6007).
@main struct ReadAloudWorkTests {
    @MainActor static func main() async {
        await aStopDuringTheLookupTurnsTheSessionOffAfterItWasTurnedOn()
        await aCallCancelsAPendingLookupWithoutTouchingAudio()
        await noVoiceLeavesTheSessionOff()
        await lookupsRunOneAtATimeInOrder()
        await answersComeBackOnTheMainThread()
        await warmingUpLoadsTheVoicesOffTheMainThreadBeforeAnyLookup()
        await aLookupPastTheBoundGivesUpAndLeavesTheSessionOff()
        await aLookupWithinTheBoundIsNotCutShort()
        await theSynthesizerIsMadeOffTheMainThreadBeforeTheVoicesAndAnyRead()
        await speakingAndStoppingRunInTheOrderAskedWithTheSession()
        await aStuckWarmUpLeavesTheMainThreadFree()
        if failures > 0 { print("\(failures) read aloud work test(s) failed"); exit(1) }
        print("Read aloud work tests passed")
    }

    @MainActor static func aCallCancelsAPendingLookupWithoutTouchingAudio() async {
        let log = Log(), gate = DispatchSemaphore(value: 0)
        let work = work(log, gate: gate)
        let cancel = work.prepare("en") { _ in check(false, "a cancelled voice reached the reader") }
        check(cancel(), "the call did not win against a pending voice")
        gate.signal()
        await withCheckedContinuation { done in work.run { done.resume() } }
        check(log.all == ["find en"], "a late voice changed the call's audio")
    }

    /// The race behind a stop: the session's turn-off, asked for while the
    /// voice is still being found, must not be overtaken by the turn-on.
    @MainActor static func aStopDuringTheLookupTurnsTheSessionOffAfterItWasTurnedOn() async {
        let log = Log(), gate = DispatchSemaphore(value: 0)
        let work = work(log, gate: gate)
        let voice: String? = await withCheckedContinuation { done in
            work.find("en-US") { done.resume(returning: $0) }
            work.deactivate()
            gate.signal()
        }
        check(voice == "voice en-US", "the lookup's voice came back as \(String(describing: voice))")
        gate.signal()
        _ = await withCheckedContinuation { done in work.find("none") { done.resume(returning: $0) } }
        check(log.all == ["find en-US", "on", "off", "find none"], "order was \(log.all)")
    }

    @MainActor static func noVoiceLeavesTheSessionOff() async {
        let log = Log()
        let work = work(log)
        let voice = await withCheckedContinuation { done in work.find("none") { done.resume(returning: $0) } }
        check(voice == nil, "found a voice for none")
        check(log.all == ["find none"], "with no voice the session was touched: \(log.all)")
    }

    /// Several replies asked for in a row hold one thread, not one each.
    @MainActor static func lookupsRunOneAtATimeInOrder() async {
        let log = Log()
        let work = work(log)
        var answers: [String] = []
        for language in ["en", "fr", "de"] {
            work.find(language) { answers.append($0 ?? "nil") }
        }
        _ = await withCheckedContinuation { done in work.find("ja") { done.resume(returning: $0) } }
        check(answers == ["voice en", "voice fr", "voice de"], "answers were \(answers)")
        check(log.mostAtOnce == 1, "\(log.mostAtOnce) lookups ran at once")
        check(log.all == ["find en", "on", "find fr", "on", "find de", "on", "find ja", "on"], "order was \(log.all)")
    }

    @MainActor static func answersComeBackOnTheMainThread() async {
        let work = work(Log())
        let onMain = await withCheckedContinuation { done in work.find("en") { _ in done.resume(returning: Thread.isMainThread) } }
        check(onMain, "the voice came back off the main thread")
    }

    /// The voice list loads ahead of the first read, off the main thread, and
    /// a read asked for while it loads waits for it rather than racing it.
    @MainActor static func warmingUpLoadsTheVoicesOffTheMainThreadBeforeAnyLookup() async {
        let log = Log(), loadGate = DispatchSemaphore(value: 0)
        let work = work(log, loadGate: loadGate)
        work.warmUp()
        let voice: String? = await withCheckedContinuation { done in
            work.find("en") { done.resume(returning: $0) }
            check(log.all.allSatisfy { $0 != "find en" }, "the lookup ran before the voices loaded: \(log.all)")
            loadGate.signal()
        }
        check(voice == "voice en", "the voice after warming up was \(String(describing: voice))")
        check(log.all == ["load", "find en", "on"], "order was \(log.all)")
    }

    /// Voices that take longer than the bound: the read gives up once, and
    /// the lookup finishing later neither answers again nor turns the session on.
    @MainActor static func aLookupPastTheBoundGivesUpAndLeavesTheSessionOff() async {
        let log = Log(), gate = DispatchSemaphore(value: 0)
        let work = work(log, gate: gate)
        var answers: [String] = []
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            work.prepare("en", bound: 0.1) { answer in
                if case .voice(let voice) = answer { answers.append(voice ?? "nil") } else { answers.append("timed out") }
                done.resume()
            }
        }
        gate.signal()
        gate.signal()
        // The lookup ends after the bound; wait for it, then for the main thread.
        _ = await withCheckedContinuation { done in work.find("none") { done.resume(returning: $0) } }
        check(answers == ["timed out"], "answers were \(answers)")
        check(log.all == ["find en", "find none"], "the session was touched after giving up: \(log.all)")
    }

    @MainActor static func aLookupWithinTheBoundIsNotCutShort() async {
        let log = Log()
        let work = work(log)
        var answers: [String] = []
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            work.prepare("en", bound: 5) { answer in
                if case .voice(let voice) = answer { answers.append(voice ?? "nil") } else { answers.append("timed out") }
                done.resume()
            }
        }
        try? await Task.sleep(for: .milliseconds(100))
        check(answers == ["voice en"], "answers were \(answers)")
        check(log.all == ["find en", "on"], "order was \(log.all)")
    }

    /// As the reader starts: the synthesizer is made on the queue, not the
    /// main thread, then the voices load, then a read finds its voice.
    @MainActor static func theSynthesizerIsMadeOffTheMainThreadBeforeTheVoicesAndAnyRead() async {
        let log = Log()
        let work = work(log)
        work.run { log.add(Thread.isMainThread ? "make on main" : "make") }
        work.warmUp()
        _ = await withCheckedContinuation { done in work.find("en") { done.resume(returning: $0) } }
        check(log.all == ["make", "load", "find en", "on"], "order was \(log.all)")
    }

    /// A reply spoken, then stopped: the speech follows the session's
    /// turn-on, and the stop and turn-off follow the speech.
    @MainActor static func speakingAndStoppingRunInTheOrderAskedWithTheSession() async {
        let log = Log()
        let work = work(log)
        _ = await withCheckedContinuation { done in
            work.find("en") { voice in
                work.run { log.add("speak") }
                done.resume(returning: voice)
            }
        }
        work.run { log.add(Thread.isMainThread ? "stop on main" : "stop") }
        work.deactivate()
        _ = await withCheckedContinuation { done in work.find("none") { done.resume(returning: $0) } }
        check(log.all == ["find en", "on", "speak", "stop", "off", "find none"], "order was \(log.all)")
    }

    /// The synthesizer or the voices stuck as the reader starts: the main
    /// thread is not held, and a read still gives up at its bound.
    @MainActor static func aStuckWarmUpLeavesTheMainThreadFree() async {
        let log = Log(), loadGate = DispatchSemaphore(value: 0)
        let work = work(log, loadGate: loadGate)
        let start = Date()
        work.run { log.add("make") }
        work.warmUp()
        check(Date().timeIntervalSince(start) < 0.05, "starting held the main thread for \(Date().timeIntervalSince(start))s")
        let answer: String = await withCheckedContinuation { done in
            work.prepare("en", bound: 0.1) { answer in
                if case .voice = answer { done.resume(returning: "voice") } else { done.resume(returning: "timed out") }
            }
        }
        check(answer == "timed out", "the read behind a stuck warm-up answered \(answer)")
        loadGate.signal()
        _ = await withCheckedContinuation { done in work.find("none") { done.resume(returning: $0) } }
        check(log.all == ["make", "load", "find en", "find none"], "order was \(log.all)")
    }
}
