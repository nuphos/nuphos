#if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
import Foundation
import Observation
import UIKit

/// The phone's WindowGroup may never appear in a CarPlay-only launch.
/// Both scenes share the existing app session, with a single in-flight restore.
@MainActor @Observable
final class CarVoiceBootstrap {
    // Only an opted-in iPhone build can share a workspace across scenes.
    // Other builds and iPad windows keep their normal SwiftUI lifetimes.
    static var enabled: Bool {
        guard #available(iOS 26.4, *), UIDevice.current.userInterfaceIdiom == .phone,
              let manifest = Bundle.main.infoDictionary?["UIApplicationSceneManifest"] as? [String: Any],
              let configs = manifest["UISceneConfigurations"] as? [String: Any] else { return false }
        return configs["CPTemplateApplicationSceneSessionRoleApplication"] != nil
    }

    static let shared = CarVoiceBootstrap()
    let auth: AuthSession
    @ObservationIgnored private weak var home: AgentStore?
    @ObservationIgnored private var generation: Int?
    @ObservationIgnored private var pending: Task<Void, Never>?
    private(set) var restoring = false

    init() { self.auth = AuthSession() }

    func restoreIfNeeded() async {
        if let pending { await pending.value; return }
        guard case .restoring = auth.state else { return }
        restoring = true
        let job = Task { @MainActor [self] in
            await auth.restore()
            restoring = false
            pending = nil
        }
        pending = job
        await job.value
    }

    /// A car launch keeps this workspace alive until disconnect. When Home appears
    /// it adopts the same object instead of discarding an existing call.
    func workspace(user: NuphosUser, token: String) -> AgentStore {
        if let home, generation == auth.generation, home.token == token, home.userId == user.id {
            return home
        }
        let result = AgentStore(token: token)
        result.userId = user.id
        result.me = ChatMessage.Sender(name: user.name, avatarURL: user.avatarURL)
        home = result
        generation = auth.generation
        return result
    }

    var readyForCar: Bool {
        guard !restoring, auth.aiConsentAccepted, !auth.unverified,
              let token = auth.token, !token.isEmpty, let user = auth.user else { return false }
        return MobileOnboardingEntry.canOpenCarWorkspace(user: user, token: token)
    }
}
#endif
