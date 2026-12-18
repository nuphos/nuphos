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

    @Test static func installingWaitsAreNamed() throws {
        let installing = try login(#"{"attemptId":"a","state":"starting","expiresAt":"x","installing":true}"#)
        let preparing = try login(#"{"attemptId":"a","state":"starting","expiresAt":"x"}"#)
        #expect(installing.wait == .installing)
        #expect(preparing.wait == .preparing)
        // The CLI install may take minutes, so it is allowed to wait longer than a stalled first page.
        #expect(installing.wait!.slowAfter > preparing.wait!.slowAfter)
    }

    @Test static func anAnsweredQuestionWaitsForTheNextPage() throws {
        let answered = try login(#"""
        {"attemptId":"a","state":"awaiting_authorization","step":{"kind":"choose","message":"Sign in","options":[{"value":"account","label":"Account"}]},"codeSubmitted":true}
        """#)
        #expect(answered.wait == .continuing)
        #expect(answered.needsAnswer == false)
    }

    /// Hermes Agent and Pi put a device page's code in the step's instructions. The sheet shows it as a device code
    /// only when the sentence is exactly that and the page takes no pasted answer.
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

    /// Every sign-in the runtimes run, as the sheet reaches it: a page or question it shows a field or buttons for
    /// is answerable, one it only waits on is not, and neither waits on a stale submitted mark.
    @Test static func eachProvidersPagesCanBeAnswered() throws {
        // Claude Code: the authorize page, then the code it shows.
        let claude = try login(#"{"attemptId":"a","state":"awaiting_authorization","authorizationUrl":"https://claude.ai/oauth/authorize?x=1"}"#)
        #expect(claude.needsAnswer && claude.wait == nil)
        // Codex and Grok Build: a device code, nothing to type.
        let device = try login(#"{"attemptId":"a","state":"awaiting_authorization","verificationUri":"https://auth.openai.com/codex/device","userCode":"ABCD-1234"}"#)
        #expect(!device.needsAnswer && device.wait == nil && device.url != nil)
        // Antigravity after "how should it sign in": the Google page takes the code, once the stale mark is gone.
        let google = try login(#"{"attemptId":"a","state":"awaiting_authorization","authorizationUrl":"https://accounts.google.com/o/oauth2/auth?s=1"}"#)
        #expect(google.needsAnswer && google.wait == nil)
        // DeepSeek Harness: the account page ends on an address to paste; the key method asks for the key.
        let address = try login(#"{"attemptId":"a","state":"awaiting_authorization","step":{"kind":"browser","url":"https://platform.deepseek.com/x","paste":"address"}}"#)
        #expect(address.needsAnswer && address.url != nil)
        let key = try login(#"{"attemptId":"a","state":"awaiting_authorization","step":{"kind":"input","message":"API key","secret":true}}"#)
        #expect(key.needsAnswer && key.wait == nil)
        // Hermes Agent and Pi: a page that hands back a code.
        let code = try login(#"{"attemptId":"a","state":"awaiting_authorization","step":{"kind":"browser","url":"https://example.com/auth","paste":"code"}}"#)
        #expect(code.needsAnswer)
        // Cursor, CodeBuddy and MiniMax: a page the runtime watches itself, with nothing to type.
        let watched = try login(#"{"attemptId":"a","state":"awaiting_authorization","step":{"kind":"browser","url":"https://example.com/auth"}}"#)
        #expect(!watched.needsAnswer && watched.wait == nil && watched.url != nil)
    }

    private static func attempt(_ state: String) -> WorkspaceAPI.Login {
        WorkspaceAPI.Login(attemptId: "a1", state: state, authorizationUrl: nil, verificationUri: "https://example.com/device",
                           userCode: "ABCD-1234", error: state == "failed" ? "Sign-in ended" : nil, codeSubmitted: nil)
    }
}
