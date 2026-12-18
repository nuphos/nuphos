import Foundation
import Testing
@testable import nuphos_ios

/// The Box rules `NewBoxView`, `RuntimesPage` and `AgentStore` follow (#3624).
struct NewBoxTests {
    @Test static func run() throws {
        offersABoxToAnAdministratorWhereBoxesAreMade()
        sendsDesktopsRequest()
        showsThePlansRefusalInTheServersWords()
        keepsANewBoxStartingUntilItsRuntimesJoin()
        labelsABoxsStateAndWhoMayResumeIt()
        print("New Box passed")
    }

    private static func offersABoxToAnAdministratorWhereBoxesAreMade() {
        #expect(NewBox.offered(boxAvailable: true, canCreateBox: true))
        #expect(!NewBox.offered(boxAvailable: true, canCreateBox: false), "a member is not offered a Box")
        #expect(!NewBox.offered(boxAvailable: false, canCreateBox: true), "a deployment without Boxes offers none")
        #expect(!NewBox.offered(boxAvailable: nil, canCreateBox: nil), "an older backend offers none")
    }

    private static func sendsDesktopsRequest() {
        #expect(NewBox.path == "agent/devices")
        #expect(NewBox.resumePath(deviceId: "box-1") == "agent/devices/box-1/resume")
        #expect(NewBox.defaultName(after: []) == "Computer 1")
        #expect(NewBox.defaultName(after: ["Computer 2", "Computer 10", "Mac", "My Computer 40"]) == "Computer 11")

        let named = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(
            NewBox.request(typed: "  Build box \n", labels: [], teamId: "team-1"))) as! [String: String]
        #expect(named == ["label": "Build box", "teamId": "team-1"], "only the name and team are sent; the backend picks the size")

        let unnamed = NewBox.request(typed: "   ", labels: ["Computer 1"], teamId: "team-1")
        #expect(unnamed.label == "Computer 2", "the default shown is the name sent")
    }

    private static func showsThePlansRefusalInTheServersWords() {
        let sentence = "Your plan allows 0 vCPU of running computers."
        let refused = NewBox.Failure(code: "box_vcpu_limit", message: sentence)
        #expect(refused.plan && refused.message == sentence)
        let other = NewBox.Failure(code: "box_unavailable", message: "Try again later.")
        #expect(!other.plan && other.message == "Try again later.")
        #expect(!NewBox.Failure(code: nil, message: "offline").plan)
    }

    private static func keepsANewBoxStartingUntilItsRuntimesJoin() {
        let made = Date(timeIntervalSince1970: 1_000)
        #expect(NewBox.phase(madeAt: nil, now: made, state: nil, runtimes: 0) == .idle)
        // Not listed yet, or the list read failed and kept the old one: still starting.
        #expect(NewBox.phase(madeAt: made, now: made + 20, state: nil, runtimes: 0) == .starting)
        #expect(NewBox.phase(madeAt: made, now: made + 20, state: "connecting", runtimes: 0) == .starting)
        #expect(NewBox.phase(madeAt: made, now: made + 20, state: "running", runtimes: 5) == .ready)
        #expect(NewBox.phase(madeAt: made, now: made + 20, state: "error", runtimes: 0) == .error)
        // Desktop's five-minute timeout.
        #expect(NewBox.phase(madeAt: made, now: made + 300, state: "creating", runtimes: 0) == .starting)
        #expect(NewBox.phase(madeAt: made, now: made + 301, state: "creating", runtimes: 0) == .timeout)
        #expect(NewBox.phase(madeAt: made, now: made + 301, state: nil, runtimes: 1) == .ready)
        // Runtimes join one by one: the list is still read once the first is up.
        #expect(NewBox.Phase.starting.reads && NewBox.Phase.ready.reads, "the Ready list stops at the first runtime")
        #expect(!NewBox.Phase.idle.reads && !NewBox.Phase.error.reads && !NewBox.Phase.timeout.reads)
    }

    private static func labelsABoxsStateAndWhoMayResumeIt() {
        #expect(NewBox.stateLabel("creating") == "Starting")
        #expect(NewBox.stateLabel("connecting") == "Connecting")
        #expect(NewBox.stateLabel("paused") == "Paused")
        #expect(NewBox.stateLabel("error") == "Didn't start")
        #expect(NewBox.stateLabel("running") == nil, "a running Box shows no state")

        func box(_ access: String?) -> AgentDevice {
            AgentDevice(deviceId: "box-1", label: "Box", access: access, box: nil, metricsStatus: nil, metrics: nil)
        }
        #expect(NewBox.resumable(state: "paused", device: box("owner")))
        #expect(NewBox.resumable(state: "paused", device: box("manage")))
        #expect(NewBox.resumable(state: "paused", device: box(nil)))
        #expect(NewBox.resumable(state: "paused", device: box("use")), "everyone the Box is shared with resumes it (#7535)")
        #expect(!NewBox.resumable(state: "running", device: box("owner")))
        #expect(!NewBox.resumable(state: "creating", device: box("owner")))

        #expect(NewBox.deletePath(deviceId: "box-1") == "agent/devices/box-1")
        #expect(NewBox.deletable(isBox: true, access: "owner"))
        #expect(!NewBox.deletable(isBox: true, access: "manage"), "only its owner deletes a Box")
        #expect(!NewBox.deletable(isBox: true, access: "use"))
        #expect(!NewBox.deletable(isBox: true, access: nil))
        #expect(!NewBox.deletable(isBox: false, access: "owner"), "a personal computer is not deleted here")
    }
}
