import AVFoundation
import Foundation
import Observation
import os
#if canImport(UIKit)
import UIKit
#endif

/// Reads one assistant reply aloud with the device's own voice (#6007).
/// Nothing leaves the device. One reply at a time, in the foreground only:
/// it stops when the app leaves the foreground, the conversation closes,
/// a call or another app interrupts, or a recording starts.
@MainActor @Observable
final class ReadAloud: NSObject {
    static let shared = ReadAloud()

    enum State: Equatable { case idle, speaking }

    private(set) var state = State.idle
    /// The message being read, and the conversation it is in.
    private(set) var messageId: String?
    private(set) var sessionId: String?
    /// Why a reply could not be read, and the conversation it was asked in;
    /// only that conversation shows it, then clears it.
    struct Notice: Equatable {
        let text: String
        let sessionId: String
    }
    private(set) var notice: Notice?

    /// The synthesizer, made and driven only on the work queue.
    @ObservationIgnored private let speaker = Speaker { finished in
        Task { @MainActor in ReadAloud.shared.finished(finished.utterance) }
    }
    @ObservationIgnored private let work = ReadAloudWork<AVSpeechSynthesisVoice>(
        findVoice: { language in
            let start = Date()
            #if DEBUG
            // `-read-aloud-slow-voices`: a lookup slower than the bound, for UI tests.
            if CommandLine.arguments.contains("-read-aloud-slow-voices") { Thread.sleep(forTimeInterval: ReadAloud.voiceBound + 10) }
            #endif
            let voice = ReadAloud.bestVoice(for: language)
            ReadAloud.log.notice("read_aloud voice \(language, privacy: .public) found=\(voice != nil, privacy: .public) in \(Date().timeIntervalSince(start), format: .fixed(precision: 2), privacy: .public)s")
            return voice
        },
        setActive: { active in
            let start = Date()
            ReadAloud.setAudioSession(active: active)
            ReadAloud.log.notice("read_aloud session active=\(active, privacy: .public) in \(Date().timeIntervalSince(start), format: .fixed(precision: 2), privacy: .public)s")
        },
        loadVoices: {
            let start = Date()
            let count = AVSpeechSynthesisVoice.speechVoices().count
            ReadAloud.log.notice("read_aloud voices loaded \(count, privacy: .public) in \(Date().timeIntervalSince(start), format: .fixed(precision: 2), privacy: .public)s")
        }
    )
    /// How long a read waits for the voices before giving up with a notice.
    nonisolated static let voiceBound: TimeInterval = 15
    nonisolated static let log = Logger(subsystem: "ai.nuphos.ios", category: "read-aloud")
    @ObservationIgnored private var lastUtterance: AVSpeechUtterance?
    /// The read waiting for its voice; cleared or replaced to cancel it.
    @ObservationIgnored private var pending: UUID?
    @ObservationIgnored private var cancelLookup: (@Sendable () -> Bool)?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    override private init() {
        // Made on the main thread when the reader is first used, usually as a
        // chat first shows: logged so a slow start can be told apart from a
        // slow chat. The synthesizer and the voices are made on the work
        // queue, ahead of the first read, which waits behind them.
        let start = Date()
        super.init()
        observe()
        let speaker = speaker
        work.run { speaker.make() }
        work.warmUp()
        ReadAloud.log.notice("read_aloud ready in \(Date().timeIntervalSince(start), format: .fixed(precision: 2), privacy: .public)s")
    }

    func isReading(_ messageId: String) -> Bool { state != .idle && self.messageId == messageId }

    /// The notice for this conversation, if a reply in it could not be read.
    func notice(in sessionId: String) -> String? {
        notice?.sessionId == sessionId ? notice?.text : nil
    }

    /// Clears the notice once it has been shown, unless a newer one replaced it.
    func clearNotice(_ text: String, in sessionId: String) {
        if notice == Notice(text: text, sessionId: sessionId) { notice = nil }
    }

    /// The room the capsule takes at the top of the session's transcript, so it
    /// covers no message: its 32-point stop button, 6 points around it, 8 above.
    func capsuleInset(in sessionId: String) -> CGFloat {
        state != .idle && self.sessionId == sessionId ? 52 : 0
    }

    /// Reads the reply, replacing whatever was being read. The reply counts as
    /// being read at once, so the capsule can stop it while the voice is found.
    func read(_ markdown: String, messageId: String, sessionId: String) {
        guard !LiveVoiceSession.deviceCallActive else {
            notice = Notice(text: String(localized: "A voice call is already in progress."), sessionId: sessionId)
            return
        }
        stop()
        let speech = ReadAloudText.speech(from: markdown)
        guard !speech.chunks.isEmpty else {
            notice = Notice(text: String(localized: "This reply has nothing to read aloud."), sessionId: sessionId)
            return
        }
        self.messageId = messageId
        self.sessionId = sessionId
        state = .speaking
        let request = UUID()
        pending = request
        cancelLookup = work.prepare(speech.language, bound: Self.voiceBound) { answer in
            // Stopped, or another reply asked for, while the voice was found:
            // the stop's deactivation is queued after this activation.
            guard self.pending == request else { return }
            self.pending = nil
            self.cancelLookup = nil
            guard case .voice(let voice) = answer else {
                Self.log.notice("read_aloud voices still loading after \(Self.voiceBound, privacy: .public)s")
                self.finish(deactivate: false)
                self.notice = Notice(text: String(localized: "Voices are still loading. Try again in a moment."), sessionId: sessionId)
                return
            }
            guard let voice else {
                self.finish(deactivate: false)
                let name = Locale.current.localizedString(forIdentifier: speech.language) ?? speech.language
                self.notice = Notice(text: String(localized: "No \(name) voice is installed. Add one in Settings > Accessibility > Spoken Content > Voices."), sessionId: sessionId)
                return
            }
            Self.log.notice("read_aloud speak \(speech.chunks.count, privacy: .public) chunks")
            let utterances = speech.chunks.map { chunk in
                let utterance = AVSpeechUtterance(string: chunk)
                utterance.voice = voice
                utterance.postUtteranceDelay = 0.15
                return utterance
            }
            self.lastUtterance = utterances.last
            let speaker = self.speaker, queued = Utterances(all: utterances)
            self.work.run { speaker.speak(queued.all) }
        }
    }

    /// Stops the reading. Goes by the reader's own state, never by asking the
    /// synthesizer, so the main thread does not wait on it.
    func stop() {
        guard state != .idle else { return }
        pending = nil
        let cancelled = cancelLookup?() == true
        cancelLookup = nil
        if cancelled {
            finish(deactivate: false)
            return
        }
        lastUtterance = nil
        let speaker = speaker
        work.run { speaker.silence() }
        finish()
    }

    /// The synthesizer finished an utterance: the last one ends the reading.
    /// Compared as the object itself, not its address: a stopped reading's
    /// utterance can finish after the next reading began, and once freed its
    /// address can be reused by the next reading's utterance.
    private func finished(_ utterance: AVSpeechUtterance) {
        guard let last = lastUtterance, last === utterance else { return }
        lastUtterance = nil
        finish()
    }

    /// Stops only when the reading belongs to this conversation, as it closes.
    func stop(inSession sessionId: String) {
        if self.sessionId == sessionId { stop() }
    }

    private func finish(deactivate: Bool = true) {
        state = .idle
        messageId = nil
        sessionId = nil
        guard deactivate else { return }
        work.deactivate()
        releaseTask = Task { [work] in
            await withCheckedContinuation { done in work.run { done.resume() } }
        }
    }

    // A queued deactivation must finish before a call takes the session.
    // An idle reader need not finish warming up the system voice list.
    @ObservationIgnored private var releaseTask: Task<Void, Never>?

    func waitForRelease() async {
        await releaseTask?.value
    }

    // MARK: - Voices

    /// The best installed voice for the language, else one for the same
    /// language in another region (a zh-CN voice reads Traditional text too).
    nonisolated static func bestVoice(for language: String) -> AVSpeechSynthesisVoice? {
        let voices = AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.voiceTraits.contains(.isNoveltyVoice) == false }
        let base = language.split(separator: "-").first.map(String.init) ?? language
        let exact = voices.filter { $0.language.caseInsensitiveCompare(language) == .orderedSame }
        let sameBase = voices.filter { $0.language.lowercased().hasPrefix(base.lowercased() + "-") }
        let pool = exact.isEmpty ? sameBase : exact
        return pool.max { $0.quality.rawValue < $1.quality.rawValue }
    }

    // MARK: - Audio session

    /// Spoken audio that plays with the ring/silent switch on and lowers other
    /// apps' audio meanwhile; set only while reading. Blocks, so it runs on
    /// ReadAloudWork's queue.
    nonisolated static func setAudioSession(active: Bool) {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        if active {
            try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            try? session.setActive(true)
        } else {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
        }
        #endif
    }

    private func observe() {
        let center = NotificationCenter.default
        #if os(iOS)
        // A call, an alarm or another app taking the audio stops the reading.
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard raw == AVAudioSession.InterruptionType.began.rawValue else { return }
            MainActor.assumeIsolated { ReadAloud.shared.stop() }
        })
        // Headphones taken out stop it rather than play out loud.
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            guard raw == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
            MainActor.assumeIsolated { ReadAloud.shared.stop() }
        })
        #endif
        #if canImport(UIKit)
        // Foreground only.
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { ReadAloud.shared.stop() }
        })
        #endif
    }
}

/// Utterances made on the main thread and handed to the work queue, which
/// alone speaks them; the main thread only keeps the last one's identity.
nonisolated private struct Utterances: @unchecked Sendable { let all: [AVSpeechUtterance] }

/// An utterance the synthesizer finished, held until the main thread
/// compares it with the reading's last one.
nonisolated private struct Finished: @unchecked Sendable { let utterance: AVSpeechUtterance }

/// The synthesizer, made and used only on ReadAloudWork's queue: making it,
/// and asking it anything, can block while the speech service starts, and
/// that must not hold the main thread as a chat first shows.
nonisolated private final class Speaker: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
    private var synthesizer: AVSpeechSynthesizer?
    private let finished: @Sendable (Finished) -> Void

    init(finished: @escaping @Sendable (Finished) -> Void) {
        self.finished = finished
    }

    /// On the work queue, before any read.
    func make() {
        let start = Date()
        let synthesizer = AVSpeechSynthesizer()
        synthesizer.delegate = self
        self.synthesizer = synthesizer
        ReadAloud.log.notice("read_aloud synthesizer made in \(Date().timeIntervalSince(start), format: .fixed(precision: 2), privacy: .public)s")
    }

    func speak(_ utterances: [AVSpeechUtterance]) {
        for utterance in utterances { synthesizer?.speak(utterance) }
    }

    func silence() {
        synthesizer?.stopSpeaking(at: .immediate)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        ReadAloud.log.notice("read_aloud utterance started")
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        ReadAloud.log.notice("read_aloud utterance finished")
        finished(Finished(utterance: utterance))
    }
}
