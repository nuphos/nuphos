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

    /// Voice requests name the data sharing notice, and its refusal comes before recording. A call
    /// can always be ended, so that request does not name it.
    @Test static func namesTheDataSharingNotice() async throws {
        URLProtocol.registerClass(VoiceBackend.self)
        defer { URLProtocol.unregisterClass(VoiceBackend.self) }
        let team = VoiceBackend.team
        await #expect(throws: Whisper.Failure.self) { try await Whisper.checkAccess(token: "token", teamId: team) }
        _ = try? await LiveVoiceAPI.usage(token: "token", teamId: team)
        let calls = LiveVoiceAPI(token: "token", teamId: team)
        _ = try? await calls.startCall(sessionId: "chat")
        _ = try? await calls.renewCall(callId: "call")
        await calls.endCall(callId: "call", usage: nil)
        let notice = AccountAPI.aiConsentVersion
        #expect(VoiceBackend.notices == [
            "voice-transcriptions/access": notice, "voice-usage": notice, "voice-calls": notice,
            "voice-calls/call/renew": notice, "voice-calls/call/end": "none",
        ])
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

/// Refuses every voice request for the notice, and keeps the notice each one named.
private final class VoiceBackend: URLProtocol, @unchecked Sendable {
    static let team = "voice-notice"
    nonisolated(unsafe) static var notices: [String: String] = [:]
    override class func canInit(with request: URLRequest) -> Bool { request.url?.path.contains("/teams/\(team)/") == true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url, let path = url.path.components(separatedBy: "/teams/\(Self.team)/").last else { return }
        Self.notices[path] = request.value(forHTTPHeaderField: "x-nuphos-ai-consent-version") ?? "none"
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 403, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"error":{"code":"ai_consent_required","message":"Review the notice"}}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
