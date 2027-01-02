import Testing
@testable import nuphos_ios

/// Which Chinese characters a dictated take lands in.
struct VoiceScriptTests {
    private let spoken = "我们用 GitHub 发布软件"
    private let traditional = "我們用 GitHub 發佈軟件"

    @Test(arguments: [["zh-Hans"], ["zh-Hans-HK"], ["zh-CN"], ["en-US", "zh-Hans-US"], ["zh-Hans-CN", "zh-Hant-TW"], ["en-US"], []])
    func keepsTranscript(preferred: [String]) {
        #expect(Whisper.chineseScript(spoken, preferred: preferred) == spoken)
    }

    @Test(arguments: [["zh-Hant"], ["zh-Hant-CN"], ["zh-TW"], ["zh-HK"], ["zh-MO"], ["en-US", "zh-Hant-TW", "zh-Hans-CN"]])
    func convertsToTraditional(preferred: [String]) {
        #expect(Whisper.chineseScript(spoken, preferred: preferred) == traditional)
    }
}
