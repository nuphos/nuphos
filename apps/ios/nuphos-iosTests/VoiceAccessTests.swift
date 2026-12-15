import Foundation
import Testing
@testable import nuphos_ios

/// Which backend answers keep voice input from recording, and which open the subscription
/// sheet rather than an alert.
struct VoiceAccessTests {
    @Test static func run() throws {
        opensTheSheetForAMissingSubscription()
        keepsAnUnavailableServerAnAlert()
        letsAnyOtherAnswerGoAhead()
        print("Voice access passed")
    }

    private static func body(_ code: String, _ message: String) -> Data {
        Data(#"{"error":{"code":"\#(code)","message":"\#(message)"}}"#.utf8)
    }

    private static func opensTheSheetForAMissingSubscription() {
        let refusal = Whisper.refusal(body("subscription_required", "Voice input is included with a Nuphos subscription."))
        #expect(refusal?.needsSubscription == true)
        #expect(refusal?.errorDescription == "Voice input is included with a Nuphos subscription.")
    }

    private static func keepsAnUnavailableServerAnAlert() {
        let refusal = Whisper.refusal(body("voice_unavailable", "Voice input is not available on this server."))
        #expect(refusal != nil, "a server without a key refuses before recording")
        #expect(refusal?.needsSubscription == false, "a server without a key is not a subscription")
        #expect(refusal?.errorDescription == "Voice input is not available on this server.")
    }

    private static func letsAnyOtherAnswerGoAhead() {
        #expect(Whisper.refusal(Data()) == nil, "an allowed team gets an empty 204")
        #expect(Whisper.refusal(body("not_found", "Not found")) == nil, "an older backend has no such route")
        #expect(Whisper.refusal(body("transcription_failed", "The recording couldn't be transcribed.")) == nil)
        #expect(Whisper.refusal(Data("<html>".utf8)) == nil)
    }
}
