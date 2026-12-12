import Foundation
import Testing
@testable import nuphos_ios

enum TaskFollowsBotTests {
    @Test static func run() {
        aTaskUnderABotFollowsIt()
        aConversationWithoutASourceKeepsItsOwnControls()
        print("Task follows Bot passed")
    }

    private static func detail(_ json: String) -> AgentConversationDetail {
        try! JSONDecoder().decode(AgentConversationDetail.self, from: Data(json.utf8))
    }

    // The backend sends credentialSource only for a Task whose credentials, computers and mode are its Bot's.
    private static func aTaskUnderABotFollowsIt() {
        #expect(detail(#"{"agentRuntime":"claude-code","credentialSource":{"sessionId":"bot"}}"#).followsBot)
    }

    private static func aConversationWithoutASourceKeepsItsOwnControls() {
        #expect(!detail(#"{"agentRuntime":"claude-code"}"#).followsBot)
    }
}
