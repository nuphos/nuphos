import Foundation

/// The existing device catalog, including its explicit access and metrics freshness.
struct AgentDevice: Decodable, Sendable {
    struct Box: Decodable, Sendable {
        let state: String
        /// While an Update restarts its host; the backend drops it once the host is back or gives up.
        var updateStartedAt: String? = nil
    }
    struct Metrics: Decodable, Sendable {
        struct Capacity: Decodable, Sendable {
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
    let box: Box?
    let metricsStatus: String?
    let metrics: Metrics?
    /// The id this computer opens its desktop by: present on the viewer's own online computer whose host can.
    var desktopRuntimeId: String? = nil
    /// Whether its host is connected now; nil from older backends.
    var online: Bool? = nil
    /// The Nuphos Desktop on one of the viewer's own computers, and the update it downloaded.
    struct App: Decodable, Sendable {
        struct Update: Decodable, Sendable {
            let version: String
            let ready: Bool
        }
        let version: String
        var update: Update? = nil
    }
    /// Present only on the viewer's own computers that run Nuphos Desktop.
    var app: App? = nil
    /// When its host last connected: the first report on a new connection sets it.
    var lastSeenAt: String? = nil
    /// A Box that brings its runtime by itself, as a new account's free one does: one coming up, or
    /// one whose host is up but whose runtime is not listed yet, as a host goes online before its
    /// runtime is listed (#4839). A running Box whose host is down is not on its way.
    var isStarting: Bool {
        ["creating", "connecting"].contains(box?.state) || (box?.state == "running" && online == true)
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

    /// Desktop's `canManage`: a member who may only use a computer sees it without the
    /// controls the backend would refuse. A team role grants nothing here (box-access.ts).
    var canManage: Bool { access != "use" }

    /// Desktop's `canAddAgent`: a new runtime goes on a running computer the viewer
    /// manages, since adding one configures that computer.
    var canAddRuntime: Bool { running && canManage }
}

/// How the conversation's computer stands right now, as its chat tells it.
enum ComputerPresence: Equatable {
    case online, offline
    /// A paused Box, by its label: sending a message resumes it.
    case paused(label: String)

    /// Only the device list says an offline Box is paused. Until that list has
    /// loaded (`devices` nil) nothing is said, so a paused Box never shows offline first.
    static func of(_ local: RuntimeInstance.Local?, devices: [AgentDevice]?) -> ComputerPresence {
        guard let local, local.online == false else { return .online }
        guard let devices else { return .online }
        if let device = devices.first(where: { $0.deviceId == local.deviceId }), device.box?.state == "paused" {
            return .paused(label: device.label)
        }
        return .offline
    }
}

struct SelectorBox: Identifiable {
    let id: String
    let label: String
    let device: AgentDevice?
    var agents: [RuntimeInstance]
    var isComputer: Bool { device.map { $0.box == nil } ?? (agents.first?.local != nil) }
    /// Desktop's `unavailable`: every agent on it is offline, so the picker shows it as one row.
    var offline: Bool { !agents.isEmpty && agents.allSatisfy { $0.local?.online == false } }

    /// Desktop's `selectorBoxes`: the picker's boxes, with offline computers last.
    static func picker(_ agents: [RuntimeInstance], devices: [AgentDevice]) -> [SelectorBox] {
        let boxes = grouped(agents, devices: devices)
        return boxes.filter { !$0.offline } + boxes.filter(\.offline)
    }

    static func grouped(_ agents: [RuntimeInstance], devices: [AgentDevice]) -> [SelectorBox] {
        var groups: [SelectorBox] = []
        for agent in agents {
            let id = agent.local.map { "device:\($0.deviceId)" } ?? (agent.kind == "managed" ? "cloud" : "runtime:\(agent.id)")
            if let index = groups.firstIndex(where: { $0.id == id }) { groups[index].agents.append(agent) }
            else {
                let device = devices.first { $0.deviceId == agent.local?.deviceId }
                groups.append(.init(id: id, label: device?.label ?? agent.local?.deviceLabel ?? (id == "cloud" ? "Cloud" : agent.label), device: device, agents: [agent]))
            }
        }
        return groups
    }

    /// Desktop's `managesRuntime`: a computer's runtime, Box or not, is signed in by those who
    /// manage the computer, from wherever they are; a team runtime by an administrator.
    func canSignIn(_ runtime: RuntimeInstance, administrator: Bool) -> Bool {
        Self.canSignIn(local: runtime.local != nil, device: device, administrator: administrator)
    }

    /// The same rule for an agent known only by its id, as a chat knows one the catalog may not list (#6055).
    static func canSignIn(local: Bool, device: AgentDevice?, administrator: Bool) -> Bool {
        if local { return device?.canManage == true }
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
