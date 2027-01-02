import AVFoundation
import Foundation
import Observation
#if os(iOS)
import UIKit
#endif

/// One voice-input take in the composer: record from the microphone while
/// sampling its level for the waveform, then hand the audio to Whisper.
@Observable
final class VoiceDictation {
    enum Phase { case starting, recording, transcribing }

    enum Failure: LocalizedError {
        case microphoneDenied, callActive

        var errorDescription: String? {
            switch self {
            case .microphoneDenied: "Allow microphone access for Nuphos in Settings to use voice input."
            case .callActive: String(localized: "A voice call is already in progress.")
            }
        }
    }

    private(set) var phase = Phase.starting
    /// Microphone level per sample, 0...1, oldest first.
    private(set) var levels: [CGFloat] = []
    private(set) var startedAt = Date()

    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var meter: Task<Void, Never>?
    @ObservationIgnored private let file = FileManager.default.temporaryDirectory
        .appendingPathComponent("dictation-\(UUID().uuidString).m4a")

    private static weak var recording: VoiceDictation?
    static var isRecording: Bool { recording != nil }

    func start() async throws {
        guard !LiveVoiceSession.deviceCallActive else { throw Failure.callActive }
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure.microphoneDenied }
        // Permission may have been granted while a call started on another scene.
        guard !LiveVoiceSession.deviceCallActive else { throw Failure.callActive }
        Self.recording = self
        defer { if recorder == nil { stopRecording() } }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default)
        try session.setActive(true)
        // The recording ends when the screen locks, so it stays on meanwhile.
        #if !NUPHOS_SHARE_EXTENSION
        UIApplication.shared.isIdleTimerDisabled = true
        #endif
        #endif
        let recorder = try AVAudioRecorder(url: file, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
        ])
        recorder.isMeteringEnabled = true
        recorder.record()
        self.recorder = recorder
        phase = .recording
        startedAt = Date()
        meter = Task { [weak self] in
            while !Task.isCancelled, let self, let recorder = self.recorder {
                recorder.updateMeters()
                // -50 dB and below reads as silence.
                let level = max(0, min(1, (CGFloat(recorder.averagePower(forChannel: 0)) + 50) / 50))
                self.levels.append(level)
                if self.levels.count > 200 { self.levels.removeFirst(self.levels.count - 200) }
                try? await Task.sleep(for: .milliseconds(60))
            }
        }
    }

    /// Stops recording and returns what was said.
    func finish(token: String, teamId: String) async throws -> String {
        stopRecording()
        phase = .transcribing
        defer { try? FileManager.default.removeItem(at: file) }
        return try await Whisper.transcribe(file, token: token, teamId: teamId)
    }

    func cancel() {
        stopRecording()
        try? FileManager.default.removeItem(at: file)
    }

    private func stopRecording() {
        meter?.cancel()
        recorder?.stop()
        recorder = nil
        // The UI also cancels denied starts and completed transcriptions.
        guard Self.recording === self else { return }
        Self.recording = nil
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #if !NUPHOS_SHARE_EXTENSION
        UIApplication.shared.isIdleTimerDisabled = false
        #endif
        #endif
    }
}

/// Transcription by OpenAI Whisper through Nuphos, which holds the key and
/// keeps voice input to teams with a subscription.
enum Whisper {
    /// The transcription prompt, editable in Account. Whisper copies its
    /// spelling and style, so it lists names Whisper would otherwise guess at.
    /// Whisper reads only its last 224 tokens.
    static let promptKey = "whisper-prompt"
    static let defaultPrompt = "Nuphos, Claude Code, Codex, GitHub, Linear, Slack, Discord."

    /// Which Chinese characters a transcript is written in, picked in Account.
    static let chineseScriptKey = "whisper-chinese-script"
    enum ChineseScript: String, CaseIterable { case auto, simplified, traditional }

    struct Failure: LocalizedError {
        let errorDescription: String?
        /// The team has no subscription (`402 subscription_required`): the subscription
        /// sheet rather than an alert.
        var needsSubscription = false
    }

    /// The backend's refusal of the team, `subscription_required` or `voice_unavailable`, or of
    /// the account, `ai_consent_required`, which both its routes give; nil for any other answer.
    static func refusal(_ data: Data) -> Failure? {
        let error = (try? JSONDecoder().decode(JSONValue.self, from: data))?["error"]
        let code = error?["code"]?.stringValue
        guard code == "subscription_required" || code == "voice_unavailable" || code == "ai_consent_required" else { return nil }
        return Failure(errorDescription: error?["message"]?.stringValue, needsSubscription: code == "subscription_required")
    }

    /// Asked before recording, so a take the team cannot send is never recorded. Throws the
    /// backend's refusal; any other answer, such as an older backend's 404 or no answer at
    /// all, lets the take go ahead and leaves it to `transcribe`.
    static func checkAccess(token: String, teamId: String) async throws {
        var request = apiRequest(token: token, teamId: teamId, path: "voice-transcriptions/access")
        request.timeoutInterval = 5
        guard let (data, _) = try? await TeamTextTransport.data(for: request) else { return }
        if let refusal = refusal(data) { throw refusal }
    }

    private static func apiRequest(token: String, teamId: String, path: String) -> URLRequest {
        var request = URLRequest(url: NuphosAPI.baseURL(for: token).appending(path: "teams/\(teamId)/\(path)"))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        request.setValue("nuphos-ios/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0")", forHTTPHeaderField: "x-atlas-client")
        request.setValue(AccountAPI.aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
        return request
    }

    /// Whisper writes Mandarin in Simplified characters: converted to Traditional when the first
    /// Chinese language the app or the system lists is Traditional, or, with none listed, in a
    /// Traditional region. A Simplified or Traditional choice overrides that.
    static func chineseScript(_ text: String, preferred: [String] = Locale.preferredLanguages,
                              region: String? = Locale.current.region?.identifier,
                              choice: ChineseScript = UserDefaults.standard.string(forKey: chineseScriptKey)
                                  .flatMap(ChineseScript.init) ?? .auto) -> String {
        if choice == .simplified { return text.applyingTransform(StringTransform("Hant-Hans"), reverse: false) ?? text }
        let chinese = preferred.map { Locale.Language(identifier: $0) }.first { $0.languageCode == .chinese }
        let traditional = choice == .traditional
            || chinese.map { $0.script == .hanTraditional } ?? ["TW", "HK", "MO"].contains(region)
        if !traditional { return text }
        return text.applyingTransform(StringTransform("Hans-Hant"), reverse: false) ?? text
    }

    static func transcribe(_ file: URL, token: String, teamId: String) async throws -> String {
        let boundary = UUID().uuidString
        var request = apiRequest(token: token, teamId: teamId, path: "voice-transcriptions")
        request.httpMethod = "POST"
        request.timeoutInterval = 90
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "content-type")

        var body = Data()
        let prompt = (UserDefaults.standard.string(forKey: promptKey) ?? defaultPrompt).trimmingCharacters(in: .whitespacesAndNewlines)
        if !prompt.isEmpty {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"prompt\"\r\n\r\n\(prompt)\r\n".utf8))
        }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"dictation.m4a\"\r\nContent-Type: audio/m4a\r\n\r\n".utf8))
        body.append(try Data(contentsOf: file))
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))

        let (data, response) = try await URLSession.shared.upload(for: request, from: body)
        let json = try? JSONDecoder().decode(JSONValue.self, from: data)
        let status = (response as? HTTPURLResponse)?.statusCode
        await TeamTextTransport.checkNotice(status, data)
        switch status {
        case 200: break
        case 401: throw NuphosAPI.Failure.unauthorized
        default:
            throw refusal(data) ?? Failure(errorDescription: json?["error"]?["message"]?.stringValue ?? "Nuphos couldn't be reached. Try again.")
        }
        guard var text = json?["text"]?.stringValue else {
            throw Failure(errorDescription: "The recording couldn't be transcribed.")
        }
        if json?["language"]?.stringValue == "chinese" {
            text = chineseScript(text)
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
