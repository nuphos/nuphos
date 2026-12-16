import AVFoundation
import Foundation
import os
#if os(iOS)
import UIKit
#endif

/// Abstraction over native audio capture/playback so tests can run without hardware.
protocol LiveVoiceAudioController: AnyObject {
    var isMuted: Bool { get set }

    func start(
        onAudio: @escaping @Sendable (Data) -> Void,
        onLevel: @escaping @MainActor (CGFloat) -> Void,
        onPlaybackChange: @escaping @MainActor (Bool) -> Void,
        onInterrupted: @escaping @MainActor () -> Void
    ) throws

    func enqueueOutput(pcm24kInt16: Data)
    func clearOutput()
    func stop()
}

/// Native `AVAudioEngine` pipeline for Gemini Live calls:
/// - Voice processing (AEC) enabled on input when supported
/// - 16 kHz 16-bit mono PCM capture sent in ~20 ms chunks
/// - 24 kHz 16-bit mono PCM playback with instant barge-in flush on interruption
final class LiveVoiceAudioEngine: LiveVoiceAudioController {
    enum Failure: LocalizedError {
        case invalidAudioFormat

        var errorDescription: String? {
            String(localized: "Couldn't start the microphone for this call.")
        }
    }

    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private let playbackFormat = AVAudioFormat(
        commonFormat: .pcmFormatFloat32,
        sampleRate: LiveVoiceProtocol.outputSampleRate,
        channels: 1,
        interleaved: false
    )!

    private var tapProcessor: AudioCaptureProcessor?
    private var started = false
    private var tapInstalled = false
    private var pendingPlaybackBuffers = 0
    private var playbackGeneration = 0
    private var onPlaybackChange: (@MainActor (Bool) -> Void)?
    private var onInterrupted: (@MainActor () -> Void)?
    private var interruptionObserver: NSObjectProtocol?

    var isMuted: Bool = false {
        didSet { tapProcessor?.setMuted(isMuted) }
    }

    func start(
        onAudio: @escaping @Sendable (Data) -> Void,
        onLevel: @escaping @MainActor (CGFloat) -> Void,
        onPlaybackChange: @escaping @MainActor (Bool) -> Void,
        onInterrupted: @escaping @MainActor () -> Void
    ) throws {
        guard !started else { return }
        self.onPlaybackChange = onPlaybackChange
        self.onInterrupted = onInterrupted

        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
            .playAndRecord,
            mode: .voiceChat,
            options: [.defaultToSpeaker, .allowBluetoothHFP]
        )
        try? session.setPreferredSampleRate(LiveVoiceProtocol.outputSampleRate)
        try? session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
        #if !NUPHOS_SHARE_EXTENSION
        UIApplication.shared.isIdleTimerDisabled = true
        #endif

        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { [weak self] note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw),
                  type == .began else { return }
            Task { @MainActor [weak self] in
                self?.onInterrupted?()
            }
        }
        #endif

        let inputNode = engine.inputNode
        try? inputNode.setVoiceProcessingEnabled(true)

        if playerNode.engine == nil {
            engine.attach(playerNode)
        }
        engine.connect(playerNode, to: engine.mainMixerNode, format: playbackFormat)

        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            stop()
            throw Failure.invalidAudioFormat
        }

        let processor = AudioCaptureProcessor(
            inputFormat: inputFormat,
            initialMuted: isMuted,
            onAudio: onAudio,
            onLevel: onLevel
        )
        tapProcessor = processor

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { buffer, _ in
            processor.process(buffer)
        }
        tapInstalled = true

        engine.prepare()
        do {
            try engine.start()
        } catch {
            stop()
            throw error
        }
        playerNode.play()
        started = true
    }

    func enqueueOutput(pcm24kInt16 data: Data) {
        guard started, !data.isEmpty else { return }
        let frameCount = data.count / MemoryLayout<Int16>.size
        guard frameCount > 0,
              let buffer = AVAudioPCMBuffer(
                pcmFormat: playbackFormat,
                frameCapacity: AVAudioFrameCount(frameCount)
              ),
              let channel = buffer.floatChannelData?[0] else { return }

        buffer.frameLength = AVAudioFrameCount(frameCount)
        data.withUnsafeBytes { raw in
            guard let samples = raw.bindMemory(to: Int16.self).baseAddress else { return }
            let scale: Float = 1.0 / 32768.0
            for i in 0..<frameCount {
                channel[i] = Float(Int16(littleEndian: samples[i])) * scale
            }
        }

        let gen = playbackGeneration
        let wasPlaying = pendingPlaybackBuffers > 0
        pendingPlaybackBuffers += 1
        if !wasPlaying { onPlaybackChange?(true) }

        if !playerNode.isPlaying { playerNode.play() }
        playerNode.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.playbackGeneration == gen else { return }
                self.pendingPlaybackBuffers = max(0, self.pendingPlaybackBuffers - 1)
                if self.pendingPlaybackBuffers == 0 {
                    self.onPlaybackChange?(false)
                }
            }
        }
    }

    func clearOutput() {
        playbackGeneration &+= 1
        let wasPlaying = pendingPlaybackBuffers > 0
        pendingPlaybackBuffers = 0
        if playerNode.isPlaying {
            playerNode.stop()
        }
        if started {
            playerNode.play()
        }
        if wasPlaying {
            onPlaybackChange?(false)
        }
    }

    func stop() {
        started = false
        playbackGeneration &+= 1
        if pendingPlaybackBuffers > 0 {
            pendingPlaybackBuffers = 0
            onPlaybackChange?(false)
        }
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        tapProcessor = nil
        playerNode.stop()
        engine.stop()
        if let observer = interruptionObserver {
            NotificationCenter.default.removeObserver(observer)
            interruptionObserver = nil
        }
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #if !NUPHOS_SHARE_EXTENSION
        UIApplication.shared.isIdleTimerDisabled = false
        #endif
        #endif
    }

    deinit {
        if let observer = interruptionObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }
}

/// Runs on AVAudioEngine's realtime render thread: resamples input to 16 kHz Int16 mono PCM.
private nonisolated final class AudioCaptureProcessor: @unchecked Sendable {
    /// 20 ms at 16 kHz 16-bit mono = 640 bytes.
    private static let chunkBytes = 640

    private let lock = OSAllocatedUnfairLock(initialState: State())
    private let targetFormat: AVAudioFormat
    private let converter: AVAudioConverter?
    private let onAudio: @Sendable (Data) -> Void
    private let onLevel: @MainActor (CGFloat) -> Void

    private struct State {
        var muted = false
        var pending = Data()
        var lastLevelTime: CFTimeInterval = 0
    }

    init(
        inputFormat: AVAudioFormat,
        initialMuted: Bool,
        onAudio: @escaping @Sendable (Data) -> Void,
        onLevel: @escaping @MainActor (CGFloat) -> Void
    ) {
        self.targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: LiveVoiceProtocol.inputSampleRate,
            channels: 1,
            interleaved: true
        )!
        self.converter = AVAudioConverter(from: inputFormat, to: targetFormat)
        self.onAudio = onAudio
        self.onLevel = onLevel
        lock.withLock { $0.muted = initialMuted }
    }

    func setMuted(_ muted: Bool) {
        lock.withLock {
            $0.muted = muted
            if muted { $0.pending.removeAll(keepingCapacity: true) }
        }
    }

    func process(_ buffer: AVAudioPCMBuffer) {
        guard let converter, buffer.frameLength > 0 else { return }

        let muted = lock.withLock { $0.muted }
        if muted {
            emitLevelIfDue(0)
            return
        }

        let ratio = targetFormat.sampleRate / buffer.format.sampleRate
        let capacity = max(1, AVAudioFrameCount(ceil(Double(buffer.frameLength) * ratio)) + 16)
        guard let converted = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }

        var fed = false
        var error: NSError?
        converter.convert(to: converted, error: &error) { _, outStatus in
            if fed {
                outStatus.pointee = .noDataNow
                return nil
            }
            fed = true
            outStatus.pointee = .haveData
            return buffer
        }
        guard error == nil, converted.frameLength > 0,
              let samples = converted.int16ChannelData?[0] else { return }

        let count = Int(converted.frameLength)
        let byteCount = count * MemoryLayout<Int16>.size

        var sumSquares: Double = 0
        for i in 0..<count {
            let s = Double(samples[i]) / 32768.0
            sumSquares += s * s
        }
        let rms = sqrt(sumSquares / Double(count))
        let level = CGFloat(min(1.0, max(0.0, rms * 4.0)))
        emitLevelIfDue(level)

        let chunk = Data(bytes: samples, count: byteCount)
        let toSend: [Data] = lock.withLock { state in
            guard !state.muted else { return [] }
            state.pending.append(chunk)
            var out: [Data] = []
            while state.pending.count >= Self.chunkBytes {
                out.append(Data(state.pending.prefix(Self.chunkBytes)))
                state.pending.removeFirst(Self.chunkBytes)
            }
            return out
        }

        for frame in toSend {
            onAudio(frame)
        }
    }

    private func emitLevelIfDue(_ level: CGFloat) {
        let now = CFAbsoluteTimeGetCurrent()
        let shouldEmit = lock.withLock { state -> Bool in
            guard now - state.lastLevelTime >= 0.08 else { return false }
            state.lastLevelTime = now
            return true
        }
        guard shouldEmit else { return }
        let callback = onLevel
        Task { @MainActor in callback(level) }
    }
}
