import Observation
import SwiftUI

/// Voice input into a text field, one take at a time: the access check, the recording, then its
/// words, handed back for the field. The chat composer and the Inbox's "Other…" share it.
@Observable
final class VoiceInput {
    private(set) var dictation: VoiceDictation?
    /// Which field the take is for, where several share one microphone.
    private(set) var field = 0
    /// Why the last take failed, for an alert.
    var failure: String?
    /// The team has no subscription for voice input.
    var needsSubscription = false

    @ObservationIgnored private var transcription: Task<Void, Never>?

    func start(for field: Int = 0, token: String?, teamId: String?) {
        guard dictation == nil, let token, let teamId else { return }
        guard !LiveVoiceSession.deviceCallActive else {
            show(VoiceDictation.Failure.callActive)
            return
        }
        // The microphone takes the audio session; a reply read aloud stops first.
        ReadAloud.shared.stop()
        let take = VoiceDictation()
        dictation = take
        self.field = field
        Task {
            do {
                // Before the microphone: a team that can't send a take never records one.
                try await Whisper.checkAccess(token: token, teamId: teamId)
                guard dictation === take else { return }
                try await take.start()
                // Cancelled while the permission prompt was up.
                if dictation !== take { take.cancel() }
            } catch {
                take.cancel()
                guard dictation === take else { return }
                dictation = nil
                show(error)
            }
        }
    }

    /// Transcribes the take and hands its words to `insert`, unless it is cancelled first.
    func finish(token: String?, teamId: String?, insert: @escaping (String) -> Void) {
        guard let take = dictation, let token, let teamId else { return }
        transcription = Task {
            do {
                let words = try await take.finish(token: token, teamId: teamId)
                if !Task.isCancelled, !words.isEmpty { insert(words) }
            } catch {
                if !Task.isCancelled { show(error) }
            }
            if dictation === take { dictation = nil }
        }
    }

    func cancel() {
        transcription?.cancel()
        transcription = nil
        dictation?.cancel()
        dictation = nil
    }

    /// `text` with what was said after it, a space between them unless it ends in one.
    static func append(_ words: String, to text: String) -> String {
        text.isEmpty || text.last?.isWhitespace == true ? text + words : text + " " + words
    }

    private func show(_ error: Error) {
        if (error as? Whisper.Failure)?.needsSubscription == true {
            needsSubscription = true
        } else {
            failure = error.localizedDescription
        }
    }
}

extension View {
    /// Says why a take failed: the plans for a team without a subscription, an alert for the rest.
    func voiceInputFailures(_ voice: VoiceInput, teamId: String?) -> some View {
        modifier(VoiceInputFailures(voice: voice, teamId: teamId))
    }
}

private struct VoiceInputFailures: ViewModifier {
    @Bindable var voice: VoiceInput
    let teamId: String?

    func body(content: Content) -> some View {
        content
            .alert("Voice input failed", isPresented: Binding(get: { voice.failure != nil }, set: { if !$0 { voice.failure = nil } })) {
                Button("OK", role: .cancel) { voice.failure = nil }
            } message: {
                Text(voice.failure ?? "")
            }
            .subscriptionPaywall(isPresented: $voice.needsSubscription, teamId: teamId ?? "")
    }
}

/// The microphone that starts a take. iOS only: the macOS build has no microphone entitlement.
struct VoiceInputButton: View {
    var size: CGFloat = 34
    let action: () -> Void

    var body: some View {
        #if os(iOS)
        Button(action: action) {
            LucideIcon("mic")
                .font(.system(size: 17, weight: .medium))
                .frame(width: size, height: size)
                .foregroundStyle(Theme.body)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverEffect()
        .accessibilityLabel("Voice input")
        #endif
    }
}

/// A take in its field's place. ✕ discards it; ■ transcribes it into the field; ↑, where `onSend`
/// is given, transcribes it and sends.
struct DictationBar: View {
    let dictation: VoiceDictation
    /// How much room each button takes a tap in; its circle stays 34.
    var tapSize: CGFloat = 34
    var canSend = true
    let onCancel: () -> Void
    let onFinish: () -> Void
    var onSend: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 10) {
            Button(action: onCancel) {
                icon("x", color: Theme.heading, background: Theme.muted.opacity(0.25))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel voice input")

            if dictation.phase == .recording {
                DictationWaveform(levels: dictation.levels)
                Text(dictation.startedAt, style: .timer)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(Theme.muted)
                    .fixedSize()
            } else {
                // Starting (the access check and the microphone prompt) or transcribing.
                ProgressView().controlSize(.small)
                if dictation.phase == .transcribing {
                    Text("Transcribing…")
                        .font(.subheadline)
                        .foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 0)
            }

            Button(action: onFinish) {
                icon("square", color: Theme.heading, background: Theme.muted.opacity(0.25))
            }
            .buttonStyle(.plain)
            .disabled(dictation.phase != .recording)
            .accessibilityLabel("Finish voice input")

            if let onSend {
                Button(action: onSend) {
                    icon("arrow-up", color: Theme.chatCanvas, background: Theme.heading)
                }
                .buttonStyle(.plain)
                .disabled(dictation.phase != .recording || !canSend)
                .accessibilityLabel("Send voice input")
            }
        }
    }

    private func icon(_ name: String, color: Color, background: Color) -> some View {
        LucideIcon(name)
            .font(Theme.Text.secondary.weight(.bold))
            .frame(width: 34, height: 34)
            .foregroundStyle(color)
            .background(background, in: Circle())
            .frame(width: tapSize, height: tapSize)
            .contentShape(Rectangle())
    }
}

/// The live microphone level, newest at the trailing edge; the part not yet
/// recorded is a dotted baseline.
private struct DictationWaveform: View {
    let levels: [CGFloat]

    var body: some View {
        Canvas { context, size in
            let step: CGFloat = 4, bar: CGFloat = 2
            let count = Int(size.width / step)
            let recorded = levels.suffix(count)
            let blank = count - recorded.count
            for index in 0..<count {
                let level = index < blank ? 0 : recorded[recorded.startIndex + index - blank]
                let height = max(bar, level * size.height)
                let rect = CGRect(x: CGFloat(index) * step, y: (size.height - height) / 2, width: bar, height: height)
                context.fill(Path(roundedRect: rect, cornerRadius: bar / 2),
                             with: .color(index < blank ? Theme.muted.opacity(0.5) : Theme.heading))
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: 24)
        .accessibilityHidden(true)
    }
}
