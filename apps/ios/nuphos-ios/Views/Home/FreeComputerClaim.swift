import Foundation

/// What the cloud tour's claim screen makes of one read of the new workspace's computers.
/// Foundation and the models only, so `tests/run.sh` checks it without the app.
enum FreeComputerClaim {
    /// The label the backend gives the free Box when it creates a user's first team.
    /// It is data from the server, not copy, so it is matched as written and never localized.
    static let label = "Computer 1"
    /// Seconds the screen waits with no Box at all, or on reads that keep failing, before it gives up.
    static let noComputerLimit: TimeInterval = 180
    /// Seconds after which a computer that is still starting is called slow: the screen offers to
    /// continue into the app while the computer keeps starting on its own. A listed Box that is
    /// still starting never fails, so without this the screen would wait on it indefinitely.
    static let slowAfter: TimeInterval = 60

    /// Whether the claim screen offers a way out: before the claim, once the computer failed to
    /// start, and while the last try at creating the first Bot has failed.
    static func canSkip(claimed: Bool, claimFailed: Bool, createFailed: Bool) -> Bool {
        !claimed || claimFailed || createFailed
    }

    enum Step {
        /// OpenCode on this Box can be selected: the claim is done.
        case ready(RuntimeInstance)
        /// Read again shortly.
        case wait
        /// The free computer did not start: the screen shows the failure and brings skip back.
        case failed
    }

    /// `devices` is `GET agent/devices?teamId=`; only those with a Box count. `elapsed` is the
    /// time since the screen started waiting.
    static func step(devices: [AgentDevice], runtimes: [RuntimeInstance], elapsed: TimeInterval) -> Step {
        let boxes = devices.filter { $0.box != nil }
        let openCode = { (box: AgentDevice) -> RuntimeInstance? in
            guard box.box?.state != "error" else { return nil }
            return runtimes.first {
                $0.provider == .opencode && $0.isSelectable && $0.local?.deviceId == box.deviceId
            }
        }
        // Wait on the free computer itself once it is listed, so another computer's runtime is
        // not taken while it is still starting.
        if let computer = boxes.first(where: { $0.label == label }) {
            if computer.box?.state == "error" { return .failed }
            return openCode(computer).map { .ready($0) } ?? .wait
        }
        if let match = boxes.lazy.compactMap(openCode).first { return .ready(match) }
        if boxes.isEmpty { return elapsed >= noComputerLimit ? .failed : .wait }
        return boxes.allSatisfy { $0.box?.state == "error" } ? .failed : .wait
    }
}
