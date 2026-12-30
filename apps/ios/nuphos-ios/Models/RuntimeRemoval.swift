import Foundation

/// Removing a computer (`local`) runtime from Computers & runtimes, matching Desktop's
/// `runtimeRemoval.ts` and `runtimePresentation.ts`. Cloud runtimes stay in `AgentDetailView`.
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

    /// The existing backend `DELETE /agent/devices/:deviceId/agents/:agent?teamId=...[&force=true]`
    /// request for removing a computer runtime; nil for non-local runtimes.
    static func request(for runtime: RuntimeInstance, teamId: String) -> Request? {
        guard let local = runtime.local, let agent = localRemovalId(for: runtime) else { return nil }
        var query = [URLQueryItem(name: "teamId", value: teamId)]
        if local.online == false { query.append(URLQueryItem(name: "force", value: "true")) }
        return Request(path: "agent/devices/\(local.deviceId)/agents/\(agent)", query: query)
    }

    /// Desktop's `runtimeRemovalDescription` for a computer runtime (`local.box` decides hosted copy).
    static func description(for runtime: RuntimeInstance) -> String {
        guard let local = runtime.local else { return "" }
        let hasInstance = local.instanceId?.isEmpty == false
        let onBox = local.box != nil
        if !hasInstance, !onBox, linkedLogin.contains(runtime.provider) {
            return String(localized: "This removes \(runtime.label) and its settings from \(local.deviceLabel). The CLI sign-in on \(local.deviceLabel) is yours and stays.")
        }
        if local.online == false && local.unavailableReason == nil {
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
