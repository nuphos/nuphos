#if DEBUG && os(iOS)
import Foundation
import Testing
@testable import nuphos_ios

/// Which computers mobile onboarding counts (#7625). Since #7535 sharing is one level, so a computer
/// shared with the viewer as `use` counts like one they own or that reads `manage`.
enum MobileOnboardingComputersTests {
    @Test static func run() {
        countsEveryListedComputer()
        waitsForAnyListedBox()
        print("Mobile onboarding computers passed")
    }

    private static func countsEveryListedComputer() {
        let devices = [
            device("own", access: "owner"),
            device("old-share", access: "manage"),
            device("new-share", access: "use"),
            device("box", access: "owner", box: true),
        ]
        #expect(MobileOnboardingPreview.ownComputers(in: devices).map(\.deviceId) == ["own", "old-share", "new-share"],
                "Onboarding must count a computer shared as `use`, and a Box is not one of them")
        #expect(MobileOnboardingPreview.ownComputers(in: [device("new-share", access: "use")]).count == 1,
                "A computer shared after #7535 is found")
    }

    private static func waitsForAnyListedBox() {
        #expect(MobileOnboardingPreview.cloudBox(in: [device("mac", access: "owner"), device("box", access: "use", box: true)])?.deviceId == "box",
                "A Box shared as `use` is the one onboarding waits for")
        #expect(MobileOnboardingPreview.cloudBox(in: [device("own-box", access: "owner", box: true)])?.deviceId == "own-box",
                "The viewer's own Box is the one onboarding waits for")
        #expect(MobileOnboardingPreview.cloudBox(in: [device("mac", access: "use")]) == nil, "A computer that is not a Box is not waited for")
    }

    private static func device(_ id: String, access: String, box: Bool = false) -> AgentDevice {
        let boxJSON = box ? #","box":{"state":"running"}"# : ""
        return try! JSONDecoder().decode(AgentDevice.self, from: Data(
            #"{"deviceId":"\#(id)","label":"\#(id)","access":"\#(access)","online":true,"metricsStatus":"offline","metrics":null\#(boxJSON)}"#.utf8))
    }
}
#endif
