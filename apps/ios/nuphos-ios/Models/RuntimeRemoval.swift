import Foundation

/// Removing a runtime from Computers & runtimes, matching Desktop's `runtimeRemoval.ts`
/// and `runtimePresentation.ts`.
enum RuntimeRemoval {
    struct Request: Equatable, Sendable {
        let path: String
        let query: [URLQueryItem]
    }

    /// Providers whose default runtime on a personal computer links to the user's own CLI sign-in
    /// instead of holding a copy of its own (`LINKED_LOGIN` on Desktop, #6501).
    private static let linkedLogin: Set<RuntimeInstance.Provider> = [.claudeCode, .codex]

    /// Desktop's `localRemovalId`: an added runtime by its instance id, a computer's own by its provider.
    static func localRemovalId(for runtime: RuntimeInstance) -> String? {
        guard let local = runtime.local else { return nil }
        if let instanceId = local.instanceId, !instanceId.isEmpty { return instanceId }
        return runtime.provider.rawValue
    }

    /// The existing backend `DELETE` request for removing this runtime:
    /// - computer (`local`) runtime: `DELETE /agent/devices/:deviceId/agents/:agent?teamId=...[&force=true]`
    /// - team (`cloud`) runtime: `DELETE /teams/:teamId/agent-runtimes/:id`
    static func request(for runtime: RuntimeInstance, teamId: String) -> Request? {
        if let local = runtime.local {
            guard let agent = localRemovalId(for: runtime) else { return nil }
            var query = [URLQueryItem(name: "teamId", value: teamId)]
            if local.online == false { query.append(URLQueryItem(name: "force", value: "true")) }
            return Request(path: "agent/devices/\(local.deviceId)/agents/\(agent)", query: query)
        }
        guard runtime.kind != "development" else { return nil }
        return Request(path: "teams/\(teamId)/agent-runtimes/\(runtime.id)", query: [])
    }

    /// Desktop's `runtimeRemovalDescription`: what removing this runtime takes with it.
    static func description(for runtime: RuntimeInstance, isBox: Bool = false) -> String {
        guard let local = runtime.local else {
            return runtime.kind == "managed"
                ? String(localized: "This stops the runtime and permanently deletes its files and sign-in. Your tasks' history stays in Nuphos.")
                : String(localized: "This disconnects the runtime. Your tasks stay in Nuphos.")
        }
        let hasInstance = local.instanceId?.isEmpty == false
        let onBox = isBox || local.box != nil
        if !hasInstance, !onBox, linkedLogin.contains(runtime.provider) {
            return String(localized: "This removes \(runtime.label) and its settings from \(local.deviceLabel). The CLI sign-in on \(local.deviceLabel) is yours and stays.")
        }
        if local.online == false {
            return String(localized: "\(local.deviceLabel) is offline. The runtime leaves this team now, and \(local.deviceLabel) deletes it and its sign-in the next time it connects.")
        }
        if hasInstance || !onBox {
            return String(localized: "This removes the runtime and its sign-in from \(local.deviceLabel). Your conversation history stays in Nuphos.")
        }
        return runtime.provider == .codex
            ? String(localized: "This signs \(runtime.label) out on \(local.deviceLabel) and deletes its settings there. Tasks on it stop working; their history stays in Nuphos.")
            : String(localized: "This signs \(runtime.label) out on \(local.deviceLabel) and deletes its CLI history and settings there. Tasks on it stop working; their history stays in Nuphos.")
    }
}
