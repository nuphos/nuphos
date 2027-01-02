import Foundation

/// The existing device catalog, including its explicit access and metrics freshness.
struct AgentDevice: Decodable, Equatable, Sendable {
    struct Box: Decodable, Equatable, Sendable {
        let state: String
    }
    struct Metrics: Decodable, Equatable, Sendable {
        struct Capacity: Decodable, Equatable, Sendable {
            let used: Double
            let total: Double
            var valid: Bool { used.isFinite && total.isFinite && used >= 0 && total > 0 && used <= total }
            var percent: Double { used / total * 100 }
            var formatted: String { "\((used / 1_073_741_824).formatted(.number.precision(.fractionLength(0...1)))) / \((total / 1_073_741_824).formatted(.number.precision(.fractionLength(0...1)))) GB" }
        }
        let cpuPercent: Double
        let memory: Capacity
        let disk: Capacity
    }
    let deviceId: String
    let label: String
    let access: String?
    /// Whether the viewer may delete it; missing from older backends.
    var canDelete: Bool?
    let box: Box?
    /// Node's `process.platform` of the computer, such as `win32`.
    var platform: String? = nil
    var metricsStatus: String?
    var metrics: Metrics?
    /// The id this computer opens its desktop by: present on the viewer's own online computer whose host can.
    var desktopRuntimeId: String? = nil
    /// Whether its host is connected now; nil from older backends.
    var online: Bool? = nil
    /// The providers whose custom endpoint this computer can set from here; nil from older hosts.
    var customProviders: [String]? = nil
    /// Its owner lets their Custom ACP runtime be set from here; nil from older hosts.
    var customAgentRemote: Bool? = nil
    /// A Box that brings its runtime by itself, as a new account's free one does: one coming up, or
    /// one whose host is up but whose runtime is not listed yet, as a host goes online before its
    /// runtime is listed (#4839). A running Box whose host is down is not on its way.
    var isStarting: Bool {
        ["creating", "connecting"].contains(box?.state) || (box?.state == "running" && online == true)
    }
    /// The computer apart from its load, which every reading changes.
    var withoutMetrics: AgentDevice {
        var device = self
        device.metricsStatus = nil
        device.metrics = nil
        return device
    }
    /// A live, sane reading, or nil: the picker then shows no meters at all.
    var liveMetrics: Metrics? {
        guard metricsStatus == "live", let metrics, metrics.cpuPercent.isFinite, (0...100).contains(metrics.cpuPercent),
              metrics.memory.valid, metrics.disk.valid else { return nil }
        return metrics
    }

    /// Desktop's `boxState(device) == "running"`: the host is connected, and a Box is
    /// neither paused, stopped, still being made nor in error. A Box being made is never
    /// running whatever its host says, so its own state alone decides for it.
    var running: Bool { online == true && (box.map { $0.state == "running" } ?? true) }

    /// Desktop's `canAddAgent`: a new runtime goes on a running computer in the viewer's
    /// device list, theirs or shared with them (#7535).
    var canAddRuntime: Bool { running }
}

/// How the conversation's computer stands right now, as its chat tells it.
enum ComputerPresence: Equatable {
    case online, offline
    /// The computer is connected, but the agent is not available on it.
    case unavailable(String)
    /// A paused Box, by its label: sending a message resumes it.
    case paused(label: String)

    /// Only the device list says an offline Box is paused. Until that list has
    /// loaded (`devices` nil) nothing is said, so a paused Box never shows offline first.
    static func of(_ local: RuntimeInstance.Local?, devices: [AgentDevice]?) -> ComputerPresence {
        guard let local, local.online == false else { return .online }
        if let reason = local.unavailableReason { return .unavailable(reason) }
        guard let devices else { return .online }
        if let device = devices.first(where: { $0.deviceId == local.deviceId }), device.box?.state == "paused" {
            return .paused(label: device.label)
        }
        return .offline
    }

    /// A refusal calls the computer offline whichever it is: say why the agent is not there instead.
    func reword(_ error: String?) -> String? {
        if case .unavailable(let reason) = self, error == AgentChatAPI.Conflict.runtimeOffline.errorDescription { return reason }
        return error
    }
}

struct SelectorBox: Identifiable {
    let id: String
    let label: String
    let device: AgentDevice?
    var agents: [RuntimeInstance]
    var isComputer: Bool { device.map { $0.box == nil } ?? (agents.first?.local != nil) }
    /// Desktop's `unavailable`: its computer is offline, so the picker shows it as one row.
    var offline: Bool { !agents.isEmpty && agents.allSatisfy { $0.local?.online == false && $0.local?.unavailableReason == nil } }

    /// Desktop's `selectorBoxes`: the picker's boxes, with offline computers last.
    static func picker(_ agents: [RuntimeInstance], devices: [AgentDevice], selectedId: String?) -> [SelectorBox] {
        let boxes = grouped(agents, devices: devices, selectedId: selectedId)
        return boxes.filter { !$0.offline } + boxes.filter(\.offline)
    }

    static func grouped(_ agents: [RuntimeInstance], devices: [AgentDevice], selectedId: String? = nil) -> [SelectorBox] {
        var groups: [SelectorBox] = []
        // No list shows a runtime its computer reports signed out: it is back once signed in again.
        // Unknown (nil) is not signed out. A picker's selected one stays, to be signed in again.
        for agent in agents where agent.local?.signedIn != false || agent.id == selectedId {
            let id = agent.local.map { "device:\($0.deviceId)" } ?? "runtime:\(agent.id)"
            if let index = groups.firstIndex(where: { $0.id == id }) { groups[index].agents.append(agent) }
            else {
                let device = devices.first { $0.deviceId == agent.local?.deviceId }
                groups.append(.init(id: id, label: device?.label ?? agent.local?.deviceLabel ?? agent.label, device: device, agents: [agent]))
            }
        }
        return groups
    }

    /// Desktop's `managesRuntime`: a computer's runtime, Box or not, is signed in by anyone the
    /// computer is listed for, from wherever they are; a team runtime by an administrator.
    func canSignIn(_ runtime: RuntimeInstance, administrator: Bool) -> Bool {
        Self.canSignIn(local: runtime.local != nil, device: device, administrator: administrator)
    }

    /// Desktop's `editsRuntime(instance, managesRuntime(...))` for computer runtimes:
    /// anyone the computer is listed for can remove its runtimes (online or offline).
    /// Only its owner removes a Custom ACP runtime, as only they set it.
    /// Team (cloud) runtimes stay in `AgentDetailView`.
    func canRemove(_ runtime: RuntimeInstance) -> Bool {
        Self.canRemove(runtime, device: device)
    }

    static func canRemove(_ runtime: RuntimeInstance, device: AgentDevice?) -> Bool {
        guard runtime.local != nil, let device else { return false }
        return runtime.provider != .custom || device.access == "owner"
    }

    /// The same rule for an agent known only by its id, as a chat knows one the catalog may not list (#6055).
    static func canSignIn(local: Bool, device: AgentDevice?, administrator: Bool) -> Bool {
        if local { return device != nil }
        return administrator
    }

    /// Inside its computer a runtime goes by its own name, or its provider's; never "<name> in <computer>".
    static func agentName(_ runtime: RuntimeInstance) -> String {
        guard let local = runtime.local else { return runtime.label }
        return local.agentLabel ?? runtime.providerName
    }

    /// Desktop's `agentNameTaken`: a name a runtime on this computer already goes by.
    func nameTaken(_ name: String) -> Bool {
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return agents.contains { Self.agentName($0).lowercased() == wanted }
    }

    /// Desktop's `defaultAgentName`: the provider's own name, numbered past the ones this
    /// computer already has — the 2 of "Claude Code 2".
    func defaultRuntimeName(_ provider: RuntimeInstance.Provider) -> String {
        let base = RuntimeInstance.Provider.name(provider.rawValue)
        var n = 1
        while nameTaken(n == 1 ? base : "\(base) \(n)") { n += 1 }
        return n == 1 ? base : "\(base) \(n)"
    }
}
