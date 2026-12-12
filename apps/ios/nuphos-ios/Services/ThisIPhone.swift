#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import CryptoKit
import Darwin
import Foundation
import SQLite3
import UIKit

/// The in-app runtime's four C functions (`apps/ios/runtime/include/nuphosrt.h`), looked up at
/// launch rather than linked: the app is built without the runtime by default, and such a build
/// has none of them, so This iPhone stays unavailable (#6335).
private enum RuntimeLibrary {
    typealias Initialize = @convention(c) (UnsafePointer<CChar>?) -> Int32
    typealias Command = @convention(c) (UnsafePointer<CChar>?) -> Int32
    typealias NextEvent = @convention(c) (UInt32) -> UnsafeMutablePointer<CChar>?
    typealias Free = @convention(c) (UnsafeMutablePointer<CChar>?) -> Void

    struct Functions: @unchecked Sendable {
        let initialize: Initialize
        let command: Command
        let nextEvent: NextEvent
        let free: Free
    }

    static let functions: Functions? = {
        let everywhere = UnsafeMutableRawPointer(bitPattern: -2) // RTLD_DEFAULT
        guard let initialize = dlsym(everywhere, "nr_init"), let command = dlsym(everywhere, "nr_command"),
              let next = dlsym(everywhere, "nr_next_event"), let free = dlsym(everywhere, "nr_free") else { return nil }
        return Functions(initialize: unsafeBitCast(initialize, to: Initialize.self), command: unsafeBitCast(command, to: Command.self),
                         nextEvent: unsafeBitCast(next, to: NextEvent.self), free: unsafeBitCast(free, to: Free.self))
    }()
}

/// What the app knows about This iPhone's runtime, from its events. Kept apart from the service
/// so the event handling can be tested without the runtime.
struct ThisIPhoneState: Equatable {
    enum Phase: Equatable { case off, starting, running }

    var phase: Phase = .off
    /// Its tunnel to Nuphos is up.
    var tunnelOnline = false
    /// Codex's app-server answers. iOS closes the runtime's loopback sockets while the app is
    /// suspended; the runtime reconnects on return, and until it has, this iPhone is not online.
    var codexHealthy = true
    /// Codex is signed in, once the runtime has said.
    var codexSignedIn: Bool?
    /// This iPhone's computer id, once the runtime has registered it.
    var deviceId: String?
    var message: String?

    var active: Bool { phase != .off }
    var online: Bool { tunnelOnline && codexHealthy }

    /// Applies one runtime event (a JSON object from `nr_next_event`).
    mutating func apply(_ event: [String: Any]) {
        if let registered = event["registered"] as? [String: Any] {
            deviceId = registered["deviceId"] as? String
            if phase == .starting { phase = .running }
        }
        if event["started"] != nil, phase == .starting { phase = .running }
        if let tunnel = event["tunnel"] as? [String: Any], let state = tunnel["state"] as? String {
            tunnelOnline = state == "connected" && active
            if state == "revoked" {
                phase = .off
                tunnelOnline = false
                message = String(localized: "Nuphos signed this iPhone out. Turn it on again to reconnect.")
            }
        }
        if let chatgpt = event["chatgpt"] as? [String: Any], let signedIn = chatgpt["loggedIn"] as? Bool {
            codexSignedIn = signedIn
        }
        // The runtime sign-in that Nuphos starts (the same sheet as for a desktop) finished here.
        if let login = event["runtimeLogin"] as? [String: Any], login["success"] as? Bool == true {
            codexSignedIn = true
        }
        if let codex = event["codex"] as? [String: Any] {
            if codex["connectionLost"] as? Bool == true { codexHealthy = false }
            if codex["restarted"] as? Bool == true || codex["started"] as? Bool == true { codexRecovered() }
        }
        if let health = event["health"] as? [String: Any], let codex = health["codex"] as? String {
            if codex == "ok" { codexRecovered() }
            if codex == "error" { codexHealthy = false }
        }
        if event["stopped"] != nil { tunnelOnline = false }
        if let error = event["error"] as? [String: Any] {
            if error["cmd"] as? String == "start" { phase = .off; tunnelOnline = false }
            message = error["message"] as? String
        }
    }

    /// Codex answers again: drop a message left from the dead connection.
    private mutating func codexRecovered() {
        codexHealthy = true
        if let text = message, ["app-server gone", "app-server closed", "app-server timeout", "app-server connect"]
            .contains(where: { text.contains($0) }) {
            message = nil
        }
    }
}

/// When to try `start` again after it failed, e.g. because the app opened without a network.
struct StartRetry: Equatable {
    /// Seconds to wait after the first, second, … failure; the last one repeats.
    static let delays: [TimeInterval] = [5, 15, 60, 300]

    private(set) var failures = 0
    private(set) var notBefore: Date?

    var delay: TimeInterval { Self.delays[min(max(failures - 1, 0), Self.delays.count - 1)] }

    mutating func failed(at now: Date) {
        failures += 1
        notBefore = now.addingTimeInterval(delay)
    }

    mutating func succeeded() {
        failures = 0
        notBefore = nil
    }

    func due(at now: Date) -> Bool { notBefore.map { now >= $0 } ?? false }

    /// A failed `start` is tried again unless Nuphos turned the sign-in down (`auth`): the same
    /// session would be refused again every few minutes for as long as the app stays open.
    static func retries(after error: [String: Any]) -> Bool {
        error["cmd"] as? String == "start" && error["auth"] as? Bool != true
    }

    /// Only a runtime its owner left on, now off, for the account signed in, is started again.
    static func wanted(phase: ThisIPhoneState.Phase, enabledFor: String?, account: String?) -> Bool {
        phase == .off && account != nil && enabledFor == account
    }
}

/// This iPhone as a Nuphos computer: Codex and its tools run inside this app's process, so it is
/// reachable from Nuphos only while the app is open. It signs in with the app's own Nuphos session,
/// which stays in the app's Keychain item; the runtime only holds it in memory. Turning it on is
/// remembered per account (`enabledFor`), so reopening Nuphos brings it back and another account
/// never inherits it.
@MainActor @Observable
final class ThisIPhone {
    static let shared = ThisIPhone()

    /// The runtime library is in this build. Builds are made without it unless asked for, so this
    /// is false in the App Store app.
    static var available: Bool { RuntimeLibrary.functions != nil }

    /// Whether the Runtimes page offers this iPhone. A UI test asks for it in a preview build
    /// without the runtime (`-preview-this-iphone`), where it shows Off and can never turn on.
    static var offered: Bool {
        #if DEBUG
        if PreviewIsolation.isActive && CommandLine.arguments.contains("-preview-this-iphone") { return true }
        #endif
        return available
    }

    private(set) var state = ThisIPhoneState()
    var phase: ThisIPhoneState.Phase { state.phase }
    var active: Bool { state.active }
    var online: Bool { state.online }

    let label = "Nuphos · \(UIDevice.current.model)"

    static let enabledForKey = "nuphos.thisIPhone.enabledFor"
    private var account: (key: String, token: String, origin: String)?
    /// nr_init runs once per process, for one account's folder.
    private var initializedFor: String?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var suspendTimer: Timer?
    private var suspendSent = false
    private(set) var retry = StartRetry()
    private var retryTask: Task<Void, Never>?
    /// Whether the last start was a `resume`; its retries keep that.
    private var resuming = false

    private init() {
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { ThisIPhone.shared.enteredBackground() }
        }
        // didBecomeActive is scenePhase .active: it also follows the lock screen and app switcher.
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { ThisIPhone.shared.becameActive() }
        }
    }

    static func accountKey(origin: String, userId: String) -> String {
        SHA256.hash(data: Data("\(origin)\n\(userId)".utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func root(for key: String) -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appending(path: "this-iphone/\(key)", directoryHint: .isDirectory)
    }

    /// The signed-in account changed (or the app opened): stop a runtime that belongs to another
    /// account, then start this one's again if its owner left it on.
    func signedIn(token: String?, userId: String?) {
        guard Self.available else { return }
        guard let token else {
            if active { stop(remember: true) }
            account = nil
            state.deviceId = nil
            return
        }
        // While the app checks its session again (back from the background) the user briefly
        // reads as nobody; only a different token or user ends this iPhone's runtime.
        guard let userId else { return }
        let origin = Self.origin(for: token)
        let key = Self.accountKey(origin: origin, userId: userId)
        if let current = account, current.key != key || current.token != token, active { stop(remember: true) }
        account = (key, token, origin)
        let saved = try? String(contentsOf: Self.root(for: key).appending(path: "device-id"), encoding: .utf8)
        state.deviceId = saved?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        if !active, UserDefaults.standard.string(forKey: Self.enabledForKey) == key { enable(resume: true) }
    }

    /// `resume`: the app turns this iPhone back on by itself (at launch, or retrying such a start),
    /// not its owner. The runtime then first checks that Nuphos still has it: one removed while the
    /// app was closed is not registered again.
    func enable(resume: Bool = false) {
        guard let functions = RuntimeLibrary.functions, let account, !active else { return }
        if let initializedFor, initializedFor != account.key {
            state.message = String(localized: "Close and reopen Nuphos to use this iPhone with this account.")
            return
        }
        UserDefaults.standard.set(account.key, forKey: Self.enabledForKey)
        state.message = nil
        state.phase = .starting
        if initializedFor == nil {
            let root = Self.root(for: account.key)
            try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            Self.relocate(root)
            guard functions.initialize(root.path) == 0 else {
                state.phase = .off
                state.message = String(localized: "This iPhone's runtime could not start.")
                return
            }
            initializedFor = account.key
            let pump = Thread { Self.pump(functions) }
            pump.name = "nuphos-this-iphone-events"
            pump.start()
        }
        resuming = resume
        send(["cmd": "start", "api": account.origin, "token": account.token, "label": label, "model": Self.model, "resume": resume])
    }

    /// The user's Stop: forget the choice, so reopening Nuphos leaves this iPhone offline.
    func stop() { stop(remember: false) }

    private func stop(remember: Bool) {
        if !remember { UserDefaults.standard.removeObject(forKey: Self.enabledForKey) }
        cancelRetry()
        guard active else { return }
        send(["cmd": "stop"])
        state.phase = .off
        state.tunnelOnline = false
        endBackgroundTask()
    }

    // MARK: Lifecycle

    /// iOS suspends the app soon after it leaves the screen. The background task's grace lets a
    /// step that is already running finish. Before it runs out, the runtime ends any turn still
    /// running with a note, so Nuphos does not wait on a frozen tool until its inactivity timeout.
    /// The tunnel then drops and Nuphos shows this iPhone offline. A conversation whose turn was
    /// ended this way takes a new message once the app is back: the runtime resumes its thread.
    private func enteredBackground() {
        guard active else { return }
        send(["cmd": "background"])
        endBackgroundTask()
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "This iPhone") { [weak self] in
            MainActor.assumeIsolated { self?.suspendRunningTurns(thenEnd: true) }
        }
        // No background time at all: end running turns now, before iOS suspends the app.
        guard backgroundTask != .invalid else {
            suspendRunningTurns(thenEnd: false)
            return
        }
        suspendTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.backgroundTask != .invalid else { return }
                if UIApplication.shared.backgroundTimeRemaining <= Self.suspendLead { self.suspendRunningTurns(thenEnd: false) }
            }
        }
    }

    /// Seconds before the background time runs out at which running turns are ended, enough for
    /// Codex to stop and the note to leave over the tunnel.
    static let suspendLead: TimeInterval = 10

    private func suspendRunningTurns(thenEnd: Bool) {
        suspendTimer?.invalidate()
        suspendTimer = nil
        if !suspendSent {
            suspendSent = true
            send(["cmd": "suspend"])
        }
        if thenEnd { endBackgroundTask() }
    }

    /// Back on screen: check that Codex's app-server still answers (the runtime reconnects or
    /// restarts it when not) and redial at once instead of waiting for the reconnect backoff.
    private func becameActive() {
        endBackgroundTask()
        if retry.due(at: .now) { retryStart() }
        guard phase == .running else { return }
        send(["cmd": "foreground"])
    }

    /// `start` failed (no network, Nuphos unreachable): try again after a growing delay while the
    /// app is on screen, and on the next return to it, as long as its owner still wants it on.
    private func scheduleRetry() {
        retry.failed(at: .now)
        retryTask?.cancel()
        let delay = retry.delay
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, UIApplication.shared.applicationState == .active else { return }
            self?.retryStart()
        }
    }

    private func retryStart() {
        retryTask?.cancel()
        retryTask = nil
        let enabledFor = UserDefaults.standard.string(forKey: Self.enabledForKey)
        guard StartRetry.wanted(phase: phase, enabledFor: enabledFor, account: account?.key) else { return cancelRetry() }
        enable(resume: resuming)
    }

    private func cancelRetry() {
        retryTask?.cancel()
        retryTask = nil
        retry.succeeded()
    }

    private func endBackgroundTask() {
        suspendTimer?.invalidate()
        suspendTimer = nil
        suspendSent = false
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    // MARK: Runtime events

    private func send(_ command: [String: Any]) {
        guard let functions = RuntimeLibrary.functions, initializedFor != nil,
              let data = try? JSONSerialization.data(withJSONObject: command), let text = String(data: data, encoding: .utf8) else { return }
        _ = text.withCString { functions.command($0) }
    }

    private nonisolated static func pump(_ functions: RuntimeLibrary.Functions) {
        while true {
            guard let pointer = functions.nextEvent(1000) else { continue }
            let text = String(cString: pointer)
            functions.free(pointer)
            guard let data = text.data(using: .utf8),
                  let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
            // Events marked secret carry credentials the app never needs: it has its own session.
            if event["secret"] as? Bool == true { continue }
            let box = UncheckedEvent(value: event)
            DispatchQueue.main.async { MainActor.assumeIsolated { ThisIPhone.shared.handle(box.value) } }
        }
    }

    private struct UncheckedEvent: @unchecked Sendable { let value: [String: Any] }

    func handle(_ event: [String: Any]) {
        state.apply(event)
        if (event["tunnel"] as? [String: Any])?["state"] as? String == "revoked" {
            // Removed from Nuphos (or its sign-in revoked): it must not register itself again at
            // the next launch. The owner turns it on again if they want it back.
            UserDefaults.standard.removeObject(forKey: Self.enabledForKey)
            cancelRetry()
        }
        if event["registered"] != nil || event["started"] != nil { cancelRetry() }
        if let error = event["error"] as? [String: Any], error["cmd"] as? String == "start" {
            if StartRetry.retries(after: error) { scheduleRetry() } else { cancelRetry() }
        }
        if !state.active { endBackgroundTask() }
    }

    // MARK: Helpers

    private static func origin(for token: String) -> String {
        var origin = NuphosAPI.baseURL(for: token).absoluteString
        while origin.hasSuffix("/") { origin.removeLast() }
        return origin
    }

    /// The hardware model, as Desktop reports its computer's.
    private static var model: String {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return "\(simulated) (Simulator)" }
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    /// iOS moves the app's data folder on reinstall or update, while Codex stores absolute paths in
    /// its thread database. Rewrites the old prefix so earlier threads still resume.
    static func relocate(_ root: URL) {
        let marker = root.appending(path: "last-root")
        let old = (try? String(contentsOf: marker, encoding: .utf8)) ?? ""
        defer { try? root.path.write(to: marker, atomically: true, encoding: .utf8) }
        guard !old.isEmpty, old != root.path else { return }
        let codex = root.appending(path: "codex")
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: codex.path)) ?? [])
            .filter { $0.hasPrefix("state_") && $0.hasSuffix(".sqlite") }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for name in names {
            var db: OpaquePointer?
            guard sqlite3_open(codex.appending(path: name).path, &db) == SQLITE_OK else { sqlite3_close(db); continue }
            var statement: OpaquePointer?
            let sql = "UPDATE threads SET rollout_path = replace(rollout_path, ?1, ?2), cwd = replace(cwd, ?1, ?2)"
            if sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK {
                sqlite3_bind_text(statement, 1, old, -1, transient)
                sqlite3_bind_text(statement, 2, root.path, -1, transient)
                sqlite3_step(statement)
            }
            sqlite3_finalize(statement)
            sqlite3_close(db)
        }
    }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}
#endif
