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

/// Read aloud's slow calls off the main thread, in order (#6007).
@main struct ReadAloudWorkTests {
    @MainActor static func main() async {
        await aStopDuringTheLookupTurnsTheSessionOffAfterItWasTurnedOn()
        await noVoiceLeavesTheSessionOff()
        await lookupsRunOneAtATimeInOrder()
        await answersComeBackOnTheMainThread()
        await warmingUpLoadsTheVoicesOffTheMainThreadBeforeAnyLookup()
        if failures > 0 { print("\(failures) read aloud work test(s) failed"); exit(1) }
        print("Read aloud work tests passed")
    }

    /// The race behind a stop: the session's turn-off, asked for while the
    /// voice is still being found, must not be overtaken by the turn-on.
    @MainActor static func aStopDuringTheLookupTurnsTheSessionOffAfterItWasTurnedOn() async {
        let log = Log(), gate = DispatchSemaphore(value: 0)
        let work = work(log, gate: gate)
        let voice: String? = await withCheckedContinuation { done in
            work.prepare("en-US") { done.resume(returning: $0) }
            work.deactivate()
            gate.signal()
        }
        check(voice == "voice en-US", "the lookup's voice came back as \(String(describing: voice))")
        gate.signal()
        _ = await withCheckedContinuation { done in work.prepare("none") { done.resume(returning: $0) } }
        check(log.all == ["find en-US", "on", "off", "find none"], "order was \(log.all)")
    }

    @MainActor static func noVoiceLeavesTheSessionOff() async {
        let log = Log()
        let work = work(log)
        let voice = await withCheckedContinuation { done in work.prepare("none") { done.resume(returning: $0) } }
        check(voice == nil, "found a voice for none")
        check(log.all == ["find none"], "with no voice the session was touched: \(log.all)")
    }

    /// Several replies asked for in a row hold one thread, not one each.
    @MainActor static func lookupsRunOneAtATimeInOrder() async {
        let log = Log()
        let work = work(log)
        var answers: [String] = []
        for language in ["en", "fr", "de"] {
            work.prepare(language) { answers.append($0 ?? "nil") }
        }
        _ = await withCheckedContinuation { done in work.prepare("ja") { done.resume(returning: $0) } }
        check(answers == ["voice en", "voice fr", "voice de"], "answers were \(answers)")
        check(log.mostAtOnce == 1, "\(log.mostAtOnce) lookups ran at once")
        check(log.all == ["find en", "on", "find fr", "on", "find de", "on", "find ja", "on"], "order was \(log.all)")
    }

    @MainActor static func answersComeBackOnTheMainThread() async {
        let work = work(Log())
        let onMain = await withCheckedContinuation { done in work.prepare("en") { _ in done.resume(returning: Thread.isMainThread) } }
        check(onMain, "the voice came back off the main thread")
    }

    /// The voice list loads ahead of the first read, off the main thread, and
    /// a read asked for while it loads waits for it rather than racing it.
    @MainActor static func warmingUpLoadsTheVoicesOffTheMainThreadBeforeAnyLookup() async {
        let log = Log(), loadGate = DispatchSemaphore(value: 0)
        let work = work(log, loadGate: loadGate)
        work.warmUp()
        let voice: String? = await withCheckedContinuation { done in
            work.prepare("en") { done.resume(returning: $0) }
            check(log.all.allSatisfy { $0 != "find en" }, "the lookup ran before the voices loaded: \(log.all)")
            loadGate.signal()
        }
        check(voice == "voice en", "the voice after warming up was \(String(describing: voice))")
        check(log.all == ["load", "find en", "on"], "order was \(log.all)")
    }
}
