import Foundation
import Testing
@testable import nuphos_ios

enum AgentSignInTests {
    /// iOS can suspend this iPhone's runtime mid sign-in: Nuphos ends the attempt, yet the runtime
    /// finishes signing in. Its own answer settles an ended attempt, and nothing else changes.
    @Test static func settlesAnEndedAttemptByTheRuntime() {
        let ended = attempt("failed")
        #expect(ended.settled(runtimeSignedIn: true).state == "connected")
        #expect(ended.settled(runtimeSignedIn: true).attemptId == "a1")
        #expect(ended.settled(runtimeSignedIn: false).state == "failed")
        #expect(ended.settled(runtimeSignedIn: nil).state == "failed")
        #expect(attempt("awaiting_authorization").settled(runtimeSignedIn: true).pending)
    }

    /// What the backend returns for each sign-in the Box runtimes run (`publicLogin`), decoded as the app does.
    private static func login(_ json: String) throws -> WorkspaceAPI.Login {
        try JSONDecoder().decode(WorkspaceAPI.Login.self, from: Data(json.utf8))
    }

    @Test static func aDeviceCodeInTheInstructionsIsShownAsACode() throws {
        func step(_ instructions: String, paste: String? = nil) throws -> WorkspaceAPI.Login.Step {
            let escaped = instructions.replacingOccurrences(of: "\"", with: "\\\"")
            let tail = paste.map { ",\"paste\":\"\($0)\"" } ?? ""
            return try #require(login(#"{"attemptId":"a","state":"awaiting_authorization","step":{"kind":"browser","url":"https://auth.openai.com/codex/device","instructions":"\#(escaped)"\#(tail)}}"#).step)
        }
        // The string Hermes Agent sent on a phone.
        #expect(try step("Enter code: 9FFK-VUL5O").deviceCode == "9FFK-VUL5O")
        #expect(try step("Enter the code ABCD-EFGH").deviceCode == "ABCD-EFGH")
        // Anything else stays as the text it is.
        #expect(try step("Enter code: 9FFK-VUL5O", paste: "code").deviceCode == nil)
        #expect(try step("Open the page, then enter code: 9FFK-VUL5O to continue").deviceCode == nil)
        #expect(try step("Enter code:").deviceCode == nil)
        #expect(try step("Enter code: 9F FK").deviceCode == nil)
    }

    private static func attempt(_ state: String) -> WorkspaceAPI.Login {
        WorkspaceAPI.Login(attemptId: "a1", state: state, authorizationUrl: nil, verificationUri: "https://example.com/device",
                           userCode: "ABCD-1234", error: state == "failed" ? "Sign-in ended" : nil, codeSubmitted: nil)
    }
}
