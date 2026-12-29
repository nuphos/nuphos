import AVFoundation
import Testing

// Temporary: finds a manual rendering setup that starts on the CI simulator. Removed before review.
struct Probe8842Tests {
    @Test @MainActor func probe() throws {
        var report: [String] = []
        for voice in [false, true] {
            for connectInput in [false, true] {
                for rate in [48_000.0, 44_100.0] {
                    let engine = AVAudioEngine()
                    let format = try #require(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1))
                    var line = "voice=\(voice) connect=\(connectInput) rate=\(rate)"
                    do {
                        try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4096)
                        let block = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096)!
                        block.frameLength = 4096
                        let set = engine.inputNode.setManualRenderingInputPCMFormat(format) { _ in block.audioBufferList }
                        line += " set=\(set)"
                        if voice {
                            do { try engine.inputNode.setVoiceProcessingEnabled(true); line += " vp=ok" }
                            catch { line += " vp=\((error as NSError).code)" }
                        }
                        let player = AVAudioPlayerNode()
                        engine.attach(player)
                        engine.connect(player, to: engine.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1))
                        let input = engine.inputNode.outputFormat(forBus: 0)
                        line += " in=\(input.sampleRate)x\(input.channelCount)"
                        if connectInput { engine.connect(engine.inputNode, to: engine.mainMixerNode, format: input) }
                        var taps = 0
                        engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: input) { _, _ in taps += 1 }
                        engine.prepare()
                        try engine.start()
                        line += " start=ok"
                        let out = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 4096)!
                        for _ in 0..<8 { _ = try engine.renderOffline(4096, to: out) }
                        line += " taps=\(taps)"
                        engine.stop()
                        engine.connect(player, to: engine.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1))
                        try engine.start()
                        line += " restart=ok running=\(engine.isRunning)"
                    } catch {
                        line += " error=\((error as NSError).code)"
                    }
                    report.append(line)
                }
            }
        }
        Issue.record(Comment(rawValue: "PROBE\n" + report.joined(separator: "\n")))
    }
}
