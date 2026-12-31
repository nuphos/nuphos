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
/// - Carries on after a route or configuration change, on the new hardware format
/// - Ends cleanly on audio interruptions and media service resets
final class LiveVoiceAudioEngine: LiveVoiceAudioController {
    enum Failure: LocalizedError {
        case invalidAudioFormat, missingCarRoute

        var errorDescription: String? {
            String(localized: "Couldn't start the microphone for this call.")
        }
    }

    private let engine: AVAudioEngine
    private let playerNode = AVAudioPlayerNode()
    private let playbackFormat = AVAudioFormat(
        commonFormat: .pcmFormatFloat32,
        sampleRate: LiveVoiceProtocol.outputSampleRate,
        channels: 1,
        interleaved: false
    )!

    private var tapProcessor: LiveVoiceCaptureProcessor?
    private var started = false
    private var tapInstalled = false
    private var pendingPlaybackBuffers = 0
    private var playbackGeneration = 0
    private var onPlaybackChange: (@MainActor (Bool) -> Void)?
    private var onInterrupted: (@MainActor () -> Void)?
    private var observers: [NSObjectProtocol] = []

    var isMuted: Bool = false {
        didSet { tapProcessor?.setMuted(isMuted) }
    }

    private let fromCar: Bool
    #if os(iOS)
    private var previousInterruptionPreference: Bool?
    #endif

    /// Tests pass an engine in manual rendering mode, which needs no audio hardware.
    init(engine: AVAudioEngine = AVAudioEngine(), fromCar: Bool = false) {
        self.fromCar = fromCar
        self.engine = engine
    }

    func start(
        onAudio: @escaping @Sendable (Data) -> Void,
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
            mode: fromCar ? .default : .voiceChat,
            options: fromCar ? [] : [.defaultToSpeaker, .allowBluetoothHFP]
        )
        try? session.setPreferredSampleRate(LiveVoiceProtocol.outputSampleRate)
        try? session.setPreferredIOBufferDuration(0.02)
        if fromCar {
            previousInterruptionPreference = session.prefersInterruptionOnRouteDisconnect
            try session.setPrefersInterruptionOnRouteDisconnect(true)
        }
        do {
            try session.setActive(true)
        } catch {
            restoreInterruptionPreference()
            throw error
        }
        #if !NUPHOS_SHARE_EXTENSION
        if !fromCar { UIApplication.shared.isIdleTimerDisabled = true }
        #endif

        observers.append(NotificationCenter.default.addObserver(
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
        })

        observers.append(NotificationCenter.default.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification,
            object: session,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.onInterrupted?()
            }
        })
        #endif

        if !fromCar { try? engine.inputNode.setVoiceProcessingEnabled(true) }

        // The engine stops itself and posts this when the hardware format changes: voice
        // processing taking effect, or a headset switching to its call mode. Set it up again.
        observers.append(NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: engine,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.restartAfterConfigurationChange(onAudio: onAudio)
            }
        })

        do {
            try startEngine(onAudio: onAudio)
        } catch {
            stop()
            throw error
        }
        started = true
    }

    #if os(iOS) && !targetEnvironment(macCatalyst)
    static func hasCarRoute(inputs: [AVAudioSession.Port], outputs: [AVAudioSession.Port]) -> Bool {
        inputs.contains(.carAudio) && outputs.contains(.carAudio)
    }
    #endif

    /// Connects playback and the microphone in the current hardware format, then starts the engine.
    private func startEngine(onAudio: @escaping @Sendable (Data) -> Void) throws {
        // Check the route after activation, before the first tap and on every
        // restart. A missing route must never fall back to the phone microphone.
        #if os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
        if fromCar {
            let route = AVAudioSession.sharedInstance().currentRoute
            guard Self.hasCarRoute(inputs: route.inputs.map(\.portType), outputs: route.outputs.map(\.portType)) else {
                throw Failure.missingCarRoute
            }
        }
        #endif
        let inputNode = engine.inputNode
        removeTap()

        if playerNode.engine == nil {
            engine.attach(playerNode)
        }
        engine.connect(playerNode, to: engine.mainMixerNode, format: playbackFormat)

        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            throw Failure.invalidAudioFormat
        }

        let processor = LiveVoiceCaptureProcessor(
            inputFormat: inputFormat,
            initialMuted: isMuted,
            onAudio: onAudio
        )
        tapProcessor = processor

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { buffer, _ in
            processor.process(buffer)
        }
        tapInstalled = true

        engine.prepare()
        try engine.start()
        playerNode.play()
    }

    /// Ends the call only if the engine cannot run again, so a dead engine never keeps the
    /// socket open and charges minutes.
    private func restartAfterConfigurationChange(onAudio: @escaping @Sendable (Data) -> Void) {
        guard started else { return }
        engine.stop()
        // Audio queued for the old configuration is dropped.
        clearOutput()
        do {
            try startEngine(onAudio: onAudio)
        } catch {
            onInterrupted?()
        }
    }

    private func removeTap() {
        guard tapInstalled else { return }
        engine.inputNode.removeTap(onBus: 0)
        tapInstalled = false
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

        if engine.isRunning, !playerNode.isPlaying { playerNode.play() }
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
        playerNode.stop()
        if started, engine.isRunning {
            playerNode.play()
        }
        if wasPlaying {
            onPlaybackChange?(false)
        }
    }

    #if os(iOS)
    private func restoreInterruptionPreference() {
        if let previousInterruptionPreference {
            try? AVAudioSession.sharedInstance().setPrefersInterruptionOnRouteDisconnect(previousInterruptionPreference)
            self.previousInterruptionPreference = nil
        }
    }
    #endif

    func stop() {
        started = false
        playbackGeneration &+= 1
        if pendingPlaybackBuffers > 0 {
            pendingPlaybackBuffers = 0
            onPlaybackChange?(false)
        }
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
        observers.removeAll()
        removeTap()
        tapProcessor = nil
        playerNode.stop()
        engine.stop()
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        restoreInterruptionPreference()
        #if !NUPHOS_SHARE_EXTENSION
        if !fromCar { UIApplication.shared.isIdleTimerDisabled = false }
        #endif
        #endif
    }

    deinit {
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
    }
}

/// Runs on AVAudioEngine's realtime render thread: resamples input to 16 kHz Int16 mono PCM.
nonisolated final class LiveVoiceCaptureProcessor: @unchecked Sendable {
    /// 20 ms at 16 kHz 16-bit mono = 640 bytes.
    private static let chunkBytes = 640

    private let lock = OSAllocatedUnfairLock(initialState: State())
    private let targetFormat: AVAudioFormat
    private let converter: AVAudioConverter?
    private let onAudio: @Sendable (Data) -> Void

    private struct State {
        var muted = false
        var pending = Data()
    }

    init(
        inputFormat: AVAudioFormat,
        initialMuted: Bool,
        onAudio: @escaping @Sendable (Data) -> Void
    ) {
        self.targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: LiveVoiceProtocol.inputSampleRate,
            channels: 1,
            interleaved: true
        )!
        self.converter = AVAudioConverter(from: inputFormat, to: targetFormat)
        self.onAudio = onAudio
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
        guard !lock.withLock({ $0.muted }) else { return }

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

        let byteCount = Int(converted.frameLength) * MemoryLayout<Int16>.size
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
}
