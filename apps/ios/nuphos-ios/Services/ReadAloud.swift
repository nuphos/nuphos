import AVFoundation
import Foundation
import Observation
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

    enum State: Equatable { case idle, speaking, paused }

    private(set) var state = State.idle
    /// The message being read, and the conversation it is in.
    private(set) var messageId: String?
    private(set) var sessionId: String?
    /// Why a reply could not be read; the conversation shows it, then clears it.
    var notice: String?

    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()
    @ObservationIgnored private var lastUtterance: AVSpeechUtterance?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    override private init() {
        super.init()
        synthesizer.delegate = self
        observe()
    }

    func isReading(_ messageId: String) -> Bool { state != .idle && self.messageId == messageId }

    /// The room the capsule takes at the top of the session's transcript, so it
    /// covers no message: its 32-point buttons, 6 points around them, 8 above.
    func capsuleInset(in sessionId: String) -> CGFloat {
        state != .idle && self.sessionId == sessionId ? 52 : 0
    }

    /// Reads the reply, replacing whatever was being read.
    func read(_ markdown: String, messageId: String, sessionId: String) {
        stop()
        let speech = ReadAloudText.speech(from: markdown)
        guard !speech.chunks.isEmpty else {
            notice = String(localized: "This reply has nothing to read aloud.")
            return
        }
        guard let voice = Self.voice(for: speech.language) else {
            let name = Locale.current.localizedString(forIdentifier: speech.language) ?? speech.language
            notice = String(localized: "No \(name) voice is installed. Add one in Settings > Accessibility > Spoken Content > Voices.")
            return
        }
        activateAudioSession()
        for chunk in speech.chunks {
            let utterance = AVSpeechUtterance(string: chunk)
            utterance.voice = voice
            utterance.postUtteranceDelay = 0.15
            synthesizer.speak(utterance)
            lastUtterance = utterance
        }
        self.messageId = messageId
        self.sessionId = sessionId
        state = .speaking
    }

    func pause() {
        guard state == .speaking else { return }
        if synthesizer.pauseSpeaking(at: .word) { state = .paused }
    }

    func resume() {
        guard state == .paused else { return }
        activateAudioSession()
        if synthesizer.continueSpeaking() { state = .speaking }
    }

    func stop() {
        guard state != .idle || synthesizer.isSpeaking else { return }
        lastUtterance = nil
        synthesizer.stopSpeaking(at: .immediate)
        finish()
    }

    /// Stops only when the reading belongs to this conversation, as it closes.
    func stop(inSession sessionId: String) {
        if self.sessionId == sessionId { stop() }
    }

    private func finish() {
        state = .idle
        messageId = nil
        sessionId = nil
        deactivateAudioSession()
    }

    // MARK: - Voices

    /// The best installed voice for the language, else one for the same
    /// language in another region (a zh-CN voice reads Traditional text too).
    static func voice(for language: String) -> AVSpeechSynthesisVoice? {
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
    /// apps' audio meanwhile; set only while reading.
    private func activateAudioSession() {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? session.setActive(true)
        #endif
    }

    private func deactivateAudioSession() {
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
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
        // Headphones taken out pause it rather than play out loud.
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            guard raw == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
            MainActor.assumeIsolated { ReadAloud.shared.pause() }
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

extension ReadAloud: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor in
            guard let last = self.lastUtterance, ObjectIdentifier(last) == id else { return }
            self.lastUtterance = nil
            self.finish()
        }
    }
}
