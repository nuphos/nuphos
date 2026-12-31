import Foundation
import Testing
@testable import nuphos_ios

/// What the custom endpoint and Custom ACP forms accept and send.
struct CustomRuntimeTests {
    private func saved(_ url: String, type: String? = nil, models: [String] = []) -> CustomEndpoint.Saved {
        .init(type: type, baseUrl: url, models: models, hasKey: true)
    }

    @Test func aGatewayIsSentTrimmedWithItsModels() {
        var draft = CustomEndpoint.Draft(provider: .claudeCode)
        #expect(!draft.complete)
        draft.baseURL = " https://gateway.example.com/v1 "
        #expect(!draft.complete, "The key is still missing")
        draft.apiKey = "key-example\n"
        draft.models = "model-a\n\n model-b "
        #expect(draft.complete)
        #expect(draft.body(teamId: "team") == .object([
            "teamId": .string("team"), "baseUrl": .string("https://gateway.example.com/v1"),
            "models": .array([.string("model-a"), .string("model-b")]), "apiKey": .string("key-example"),
        ]))
    }

    @Test(arguments: [
        ("", false), ("htt", false), ("https://", false), ("https://gateway.example.com", false),
        ("http://localhost:4000", false), ("http://127.0.0.1:4000/v1", false),
        ("http://gateway.example.com", true), ("gateway.example.com", true), ("ftp://gateway.example.com", true),
        ("https://user:pass@gateway.example.com", true),
    ])
    func onlyHTTPSOrTheComputerItselfIsAccepted(url: String, problem: Bool) {
        var draft = CustomEndpoint.Draft(provider: .codex)
        draft.baseURL = url
        #expect(draft.addressProblem == problem)
    }

    @Test func aSavedKeyIsKeptOnlyForItsOwnAddress() {
        var draft = CustomEndpoint.Draft(provider: .claudeCode, saved: saved("https://gateway.example.com/v1"))
        #expect(draft.keepsKey && draft.complete)
        #expect(draft.body(teamId: "team") == .object([
            "teamId": .string("team"), "baseUrl": .string("https://gateway.example.com/v1"), "models": .array([]),
        ]))
        draft.baseURL = "https://gateway.example.com/v2"
        #expect(draft.keepsKey)
        draft.baseURL = "https://other.example.com/v1"
        #expect(!draft.keepsKey && !draft.complete)
        draft.baseURL = "https://gateway.example.com/v1"
        draft.replacingKey = true
        #expect(!draft.keepsKey && !draft.complete)
    }

    @Test func azureTakesAResourceNameAndNeedsADeployment() {
        var draft = CustomEndpoint.Draft(provider: .codex)
        draft.azure = true
        draft.apiKey = "key-example"
        draft.resource = "https://acme-openai.openai.azure.com"
        #expect(draft.addressProblem)
        draft.resource = "acme-openai"
        #expect(!draft.addressProblem && !draft.complete)
        draft.models = "gpt-deployment"
        #expect(draft.complete)
        #expect(draft.body(teamId: "team") == .object([
            "teamId": .string("team"), "type": .string("azure"), "baseUrl": .string("https://acme-openai.openai.azure.com"),
            "models": .array([.string("gpt-deployment")]), "apiKey": .string("key-example"),
        ]))
        let back = CustomEndpoint.Draft(provider: .codex, saved: saved("https://acme-openai.openai.azure.com", type: "azure", models: ["gpt-deployment"]))
        #expect(back.azure && back.resource == "acme-openai" && back.keepsKey && back.complete)
    }

    @Test func openCodeNeedsAModelButNoKeyOnThatComputer() {
        var draft = CustomEndpoint.Draft(provider: .opencode)
        draft.baseURL = "http://localhost:11434/v1"
        #expect(!draft.complete)
        draft.models = "local-model"
        #expect(draft.complete)
        draft.baseURL = "https://gateway.example.com/v1"
        #expect(!draft.complete)
        draft.apiKey = "key-example"
        #expect(draft.complete)
    }

    @Test func theCheckReadsEveryAnswer() throws {
        let decode = { (json: String) in try JSONDecoder().decode(CustomEndpoint.Check.self, from: Data(json.utf8)) }
        #expect(try decode(#"{"host":"gateway.example.com","reached":false}"#).reached == false)
        let turnedDown = try decode(#"{"host":"gateway.example.com","reached":true,"ms":90,"failure":{"reason":"key","request":"POST /v1/messages 401"}}"#)
        #expect(turnedDown.failure == .init(reason: "key", request: "POST /v1/messages 401"))
        let models = try decode(#"{"host":"gateway.example.com","reached":true,"ms":90,"models":{"answered":1,"total":2}}"#)
        #expect(models.failure == nil && models.models == .init(answered: 1, total: 2))
    }

    @Test func customACPIsForTheOwnerWhoTurnedItOn() throws {
        let device = { (json: String) in try JSONDecoder().decode(AgentDevice.self, from: Data(json.utf8)) }
        let on = try device(#"{"deviceId":"mac","label":"Studio Mac","access":"owner","customAgentRemote":true}"#)
        #expect(CustomACP.offered(on: on, existing: []))
        #expect(!CustomACP.offered(on: try device(#"{"deviceId":"mac","label":"Studio Mac","access":"use","customAgentRemote":true}"#), existing: []))
        #expect(!CustomACP.offered(on: try device(#"{"deviceId":"mac","label":"Studio Mac","access":"owner"}"#), existing: []))
        let there = try JSONDecoder().decode(RuntimeInstance.self, from: Data(#"{"id":"local_1_mac_custom","provider":"custom","label":"Custom ACP","status":"active","kind":"local"}"#.utf8))
        #expect(!CustomACP.offered(on: on, existing: [there]))
    }

    @Test func customACPSendsWhatWasTyped() {
        var draft = CustomACP()
        #expect(!draft.complete)
        draft.command = "C:\\Tools\\my-agent.exe"
        #expect(draft.complete, "A computer on Windows has no path that starts with /")
        draft.command = " /usr/local/bin/my-agent "
        #expect(draft.complete)
        draft.arguments = "--acp\n\n--name=two words"
        draft.env[0].name = "MY_AGENT_KEY"
        draft.env[0].value = " spaced = value "
        #expect(draft.settle() == nil)
        #expect(draft.env.count == 2, "There is always an empty row for the next one")
        #expect(draft.body(teamId: "team") == .object([
            "teamId": .string("team"), "command": .string("/usr/local/bin/my-agent"),
            "args": .array([.string("--acp"), .string("--name=two words")]),
            "env": .object(["MY_AGENT_KEY": .string(" spaced = value ")]),
        ]))
        draft.name = String(repeating: "a", count: 101)
        #expect(!draft.complete, "The computer takes a name of up to 100 characters")
        draft.name = ""
        draft.env[0].name = "1KEY"
        #expect(draft.envProblem && !draft.complete)
    }

    /// Without two-factor there is no code to ask for, only a new sign-in.
    @Test func anOldSignInIsAskedForAgain() {
        let failure = { (json: String) in NuphosAPI.reauthFailure(Data(json.utf8))?.localizedDescription }
        #expect(failure(#"{"error":{"code":"reauth_required","details":{"method":"mfa"}}}"#) == NuphosAPI.Failure.reauthRequired.localizedDescription)
        #expect(failure(#"{"error":{"code":"reauth_required","details":{"method":"sign_in"}}}"#) == NuphosAPI.Failure.signInRequired.localizedDescription)
        #expect(failure(#"{"error":{"code":"forbidden"}}"#) == nil)
    }

    /// Pasted lines leave the readable field at once, each value into a hidden one.
    @Test func pastedVariablesTakeARowEach() {
        var draft = CustomACP()
        draft.env[0].name = "FIRST=one=1\nSECOND=two"
        let next = draft.settle()
        #expect(draft.env.map(\.name) == ["FIRST", "SECOND", ""])
        #expect(draft.env.map(\.value) == ["one=1", "two", ""])
        #expect(next == draft.env[1].id)
    }
}
