import Foundation
import Testing
@testable import nuphos_ios

@main struct ShareSessionLeaseTests {
    @Test static func run() {
        let context = SharedShareSession.Context(teamID: "test-team", runtimeID: "test-runtime", credentials: .object([:]), permissionMode: "auto")
        let original = SharedShareSession.Record(loginID: UUID(), leaseID: UUID(), token: "synthetic-test-only", accountID: "test-account", backend: URL(string: "https://example.invalid")!, context: context)
        #expect(SharedShareSession.matches(original, lease: original))
        #expect(!SharedShareSession.matches(nil, lease: original))
        var changed = original; changed.loginID = UUID()
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.leaseID = UUID()
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.accountID = "other-account"
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.backend = URL(string: "https://other.invalid")!
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.token = "other-synthetic-test-token"
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.context?.teamID = "other-team"
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.context?.runtimeID = "other-runtime"
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.context?.permissionMode = "bypass"
        #expect(!SharedShareSession.matches(changed, lease: original))
        changed = original; changed.context?.credentials = .object(["test": .string("different")])
        #expect(!SharedShareSession.matches(changed, lease: original))
        print("PASS: stable share lease; logout, relogin, epoch, account, backend, token, workspace, Runtime, permission and credential isolation")
    }
}
