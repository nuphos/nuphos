#if os(iOS)
import Foundation
import SQLite3
import Testing
@testable import nuphos_ios

enum ThisIPhoneTests {
    @Test @MainActor static func run() throws {
        staysOffWithoutTheRuntime()
        keysEachAccountApart()
        runsOnceRegistered()
        isOnlineOnlyWhileCodexAnswers()
        goesOffWhenNuphosSignsItOut()
        goesOffWhenStartFails()
        retriesAStartThatFailed()
        forgetsAnIPhoneNuphosSignedOut()
        stopsRetryingARejectedSignIn()
        try movesThreadPathsWithTheDataFolder()
        findsItsCodexForTheTour()
        print("This iPhone passed")
    }

    /// The app is built without the runtime unless asked for: then nothing turns on. A build that
    /// links the runtime (`build-app.sh`) skips this case.
    @MainActor private static func staysOffWithoutTheRuntime() {
        guard !ThisIPhone.available else { return }
        ThisIPhone.shared.signedIn(token: "token", userId: "u1")
        ThisIPhone.shared.enable()
        #expect(ThisIPhone.shared.phase == .off)
    }

    private static func keysEachAccountApart() {
        let key = ThisIPhone.accountKey(origin: "https://nuphos.ai", userId: "u1")
        #expect(key == ThisIPhone.accountKey(origin: "https://nuphos.ai", userId: "u1"))
        #expect(key.count == 64)
        #expect(key != ThisIPhone.accountKey(origin: "https://nuphos.ai", userId: "u2"))
        #expect(key != ThisIPhone.accountKey(origin: "https://nuphos.example", userId: "u1"))
    }

    /// The tour's third exit signs in this iPhone's Codex, not another computer's or another runtime.
    private static func findsItsCodexForTheTour() {
        func local(_ id: String, _ provider: RuntimeInstance.Provider, device: String,
                   status: RuntimeInstance.Status = .active) -> RuntimeInstance {
            RuntimeInstance(id: id, provider: provider, label: provider.rawValue, status: status, kind: "local",
                            local: .init(ownerUserId: "u1", deviceId: device, deviceLabel: device, signedIn: false))
        }
        let runtimes = [
            RuntimeInstance(id: "box", provider: .opencode, label: "OpenCode", status: .active, kind: "managed", local: nil),
            local("mac", .codex, device: "mac"),
            local("phone-claude", .claudeCode, device: "phone"),
            local("phone-stale", .codex, device: "phone", status: .disabled),
            local("phone", .codex, device: "phone"),
        ]
        #expect(ThisIPhoneClaim.runtime(in: runtimes, deviceId: "phone")?.id == "phone")
        #expect(ThisIPhoneClaim.runtime(in: runtimes, deviceId: "other") == nil)
        #expect(ThisIPhoneClaim.runtime(in: [local("phone-stale", .codex, device: "phone", status: .disabled)],
                                         deviceId: "phone") == nil)
        // The sheet's completion, not a separate local event, decides that sign-in finished.
        let phone = runtimes[4]
        #expect(ThisIPhoneClaim.signedIn(phone, before: nil, after: "phone"))
        #expect(ThisIPhoneClaim.signedIn(phone, before: "box", after: "phone"))
        #expect(!ThisIPhoneClaim.signedIn(phone, before: nil, after: nil))
        #expect(!ThisIPhoneClaim.signedIn(phone, before: "box", after: "box"))
        // A runtime id remembered for the workspace is not a sign-in made in the sheet.
        #expect(!ThisIPhoneClaim.signedIn(phone, before: "phone", after: "phone"))
    }

    private static func runsOnceRegistered() {
        var state = ThisIPhoneState(phase: .starting)
        state.apply(["registered": ["deviceId": "d1"]])
        #expect(state.phase == .running)
        #expect(state.deviceId == "d1")
        state.apply(["tunnel": ["state": "connected"]])
        #expect(state.online)
        state.apply(["chatgpt": ["loggedIn": false]])
        #expect(state.codexSignedIn == false)
        state.apply(["runtimeLogin": ["success": true]])
        #expect(state.codexSignedIn == true)
    }

    /// iOS closes Codex's socket while the app is suspended; the runtime reconnects on return.
    private static func isOnlineOnlyWhileCodexAnswers() {
        var state = ThisIPhoneState(phase: .running, tunnelOnline: true)
        state.apply(["codex": ["connectionLost": true]])
        #expect(!state.online)
        state.apply(["error": ["message": "app-server gone"]])
        state.apply(["codex": ["restarted": true]])
        #expect(state.online)
        #expect(state.message == nil)
        state.apply(["health": ["codex": "error"]])
        #expect(!state.online)
        state.apply(["health": ["codex": "ok"]])
        #expect(state.online)
        // A message that is not about the lost connection stays.
        state.apply(["error": ["message": "disk full"]])
        state.apply(["health": ["codex": "ok"]])
        #expect(state.message == "disk full")
    }

    private static func goesOffWhenNuphosSignsItOut() {
        var state = ThisIPhoneState(phase: .running, tunnelOnline: true)
        state.apply(["tunnel": ["state": "revoked"]])
        #expect(state.phase == .off)
        #expect(!state.online)
        #expect(state.message != nil)
        // A tunnel event after it is off does not bring it back online.
        state.apply(["tunnel": ["state": "connected"]])
        #expect(!state.tunnelOnline)
        // Removed while the app was closed: the start that would have registered it again ends off.
        var starting = ThisIPhoneState(phase: .starting)
        starting.apply(["tunnel": ["state": "revoked", "reason": "removed"]])
        #expect(starting.phase == .off)
        #expect(starting.message != nil)
    }

    private static func goesOffWhenStartFails() {
        var state = ThisIPhoneState(phase: .starting)
        state.apply(["error": ["cmd": "start", "message": "unauthorized"]])
        #expect(state.phase == .off)
        #expect(state.message == "unauthorized")
        var running = ThisIPhoneState(phase: .running, tunnelOnline: true)
        running.apply(["error": ["cmd": "account", "message": "busy"]])
        #expect(running.phase == .running)
    }

    /// A start that failed (the app opened offline) is tried again after a growing delay, only
    /// while its owner still wants this iPhone on for the signed-in account.
    private static func retriesAStartThatFailed() {
        let now = Date(timeIntervalSince1970: 1_000)
        var retry = StartRetry()
        #expect(!retry.due(at: now))
        retry.failed(at: now)
        #expect(!retry.due(at: now.addingTimeInterval(4)))
        #expect(retry.due(at: now.addingTimeInterval(5)))
        retry.failed(at: now)
        #expect(retry.delay == 15)
        for _ in 0..<10 { retry.failed(at: now) }
        #expect(retry.delay == StartRetry.delays.last)
        #expect(!retry.due(at: now.addingTimeInterval(299)))
        retry.succeeded()
        #expect(!retry.due(at: now.addingTimeInterval(10_000)))

        #expect(StartRetry.wanted(phase: .off, enabledFor: "k", account: "k"))
        #expect(!StartRetry.wanted(phase: .off, enabledFor: nil, account: "k"))
        #expect(!StartRetry.wanted(phase: .off, enabledFor: "other", account: "k"))
        #expect(!StartRetry.wanted(phase: .off, enabledFor: "k", account: nil))
        #expect(!StartRetry.wanted(phase: .starting, enabledFor: "k", account: "k"))
        #expect(!StartRetry.wanted(phase: .running, enabledFor: "k", account: "k"))
    }

    /// Removed in Nuphos: the choice to keep it on is forgotten, so the next launch does not
    /// register it again by itself.
    @MainActor private static func forgetsAnIPhoneNuphosSignedOut() {
        let defaults = UserDefaults.standard
        let saved = defaults.string(forKey: ThisIPhone.enabledForKey)
        defer { defaults.set(saved, forKey: ThisIPhone.enabledForKey) }
        defaults.set("k", forKey: ThisIPhone.enabledForKey)
        ThisIPhone.shared.handle(["tunnel": ["state": "connected"]])
        #expect(defaults.string(forKey: ThisIPhone.enabledForKey) == "k")
        ThisIPhone.shared.handle(["tunnel": ["state": "revoked"]])
        #expect(defaults.string(forKey: ThisIPhone.enabledForKey) == nil)
        #expect(ThisIPhone.shared.phase == .off)
        // The same when the runtime finds it removed before registering it again.
        defaults.set("k", forKey: ThisIPhone.enabledForKey)
        ThisIPhone.shared.handle(["tunnel": ["state": "revoked", "reason": "removed"]])
        #expect(defaults.string(forKey: ThisIPhone.enabledForKey) == nil)
    }

    /// Nuphos turned the sign-in down (HTTP 401/403): no retry. Other start failures still retry.
    @MainActor private static func stopsRetryingARejectedSignIn() {
        #expect(StartRetry.retries(after: ["cmd": "start", "message": "offline", "auth": false]))
        #expect(StartRetry.retries(after: ["cmd": "start", "message": "offline"]))
        #expect(!StartRetry.retries(after: ["cmd": "start", "message": "rejected", "auth": true]))
        #expect(!StartRetry.retries(after: ["cmd": "stop", "message": "x"]))

        let phone = ThisIPhone.shared
        phone.handle(["registered": ["deviceId": "d"]])
        phone.handle(["error": ["cmd": "start", "message": "Nuphos did not answer within 8 s", "auth": false]])
        #expect(phone.retry.failures == 1)
        phone.handle(["error": ["cmd": "start", "message": "Nuphos rejected the sign-in (HTTP 401)", "auth": true]])
        #expect(phone.retry.failures == 0)
        #expect(!phone.retry.due(at: .distantFuture))
    }

    /// A reinstall moves the data folder; Codex's thread database keeps absolute paths.
    private static func movesThreadPathsWithTheDataFolder() throws {
        let base = FileManager.default.temporaryDirectory.appending(path: "this-iphone-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: base) }
        let old = base.appending(path: "old"), new = base.appending(path: "new")
        let codex = new.appending(path: "codex")
        try FileManager.default.createDirectory(at: codex, withIntermediateDirectories: true)
        try old.path.write(to: new.appending(path: "last-root"), atomically: true, encoding: .utf8)
        let database = codex.appending(path: "state_5.sqlite").path
        try execute(database, """
            CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT);
            INSERT INTO threads VALUES ('t1', '\(old.path)/codex/sessions/t1.jsonl', '\(old.path)/home');
            """)

        ThisIPhone.relocate(new)

        #expect(try query(database, "SELECT rollout_path || '|' || cwd FROM threads") == "\(new.path)/codex/sessions/t1.jsonl|\(new.path)/home")
        #expect(try String(contentsOf: new.appending(path: "last-root"), encoding: .utf8) == new.path)
    }

    private static func execute(_ path: String, _ sql: String) throws {
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        guard sqlite3_open(path, &db) == SQLITE_OK, sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    private static func query(_ path: String, _ sql: String) throws -> String? {
        var db: OpaquePointer?
        var statement: OpaquePointer?
        defer { sqlite3_finalize(statement); sqlite3_close(db) }
        guard sqlite3_open(path, &db) == SQLITE_OK, sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK,
              sqlite3_step(statement) == SQLITE_ROW, let text = sqlite3_column_text(statement, 0) else { return nil }
        return String(cString: text)
    }
}
#endif
