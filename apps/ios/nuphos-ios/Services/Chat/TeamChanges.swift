import Foundation

/// The team's change stream (#3906): the server pushes which conversations and Boards changed.
enum TeamChanges {
    /// Follows the stream until cancelled and reconnects with backoff. `opened` hears each time it
    /// comes up, `dropped` each time it goes down. Returns at once on a backend from before the
    /// push, which has no such route: the caller keeps reading the way it did without it.
    static func follow(
        token: String,
        teamId: String,
        opened: @escaping @Sendable () -> Void = {},
        dropped: () -> Void = {},
        change: (SSEEvent) -> Void
    ) async {
        var failures = 0
        while !Task.isCancelled {
            var request = URLRequest(url: NuphosAPI.baseURL(for: token).appending(path: "teams/\(teamId)/agent-changes"))
            request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
            request.setValue("text/event-stream", forHTTPHeaderField: "accept")
            request.setValue("identity", forHTTPHeaderField: "accept-encoding")
            request.setValue(AgentChatAPI.clientVersion, forHTTPHeaderField: "x-atlas-client")
            request.setValue(AccountAPI.aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
            request.timeoutInterval = 60
            let started = ContinuousClock.now
            do {
                // Three missed 5 s heartbeats is a dead stream.
                for try await event in SSEClient.events(for: request, idleTimeout: .seconds(15), onOpen: opened) {
                    change(event)
                }
            } catch SSEClient.Failure.badStatus(404, _) {
                return
            } catch {}
            dropped()
            failures = ContinuousClock.now - started > .seconds(30) ? 1 : failures + 1
            try? await Task.sleep(for: .milliseconds(min(30_000, 500 << min(failures, 6))))
        }
    }

    /// Wakes each time the stream comes up (it may have missed changes while down) and on each
    /// change `matching` accepts. Changes that land while the reader is busy wake it once more,
    /// not once each. Finishes on a backend without the stream.
    static func wakes(token: String, teamId: String, matching: @escaping (SSEEvent) -> Bool) -> AsyncStream<Void> {
        let (wakes, wake) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
        let following = Task {
            await follow(token: token, teamId: teamId, opened: { wake.yield() }) { event in
                if matching(event) { wake.yield() }
            }
            wake.finish()
        }
        wake.onTermination = { _ in following.cancel() }
        return wakes
    }

    /// A Board changed: an agent, a person or a runner wrote it.
    static func names(board boardId: String) -> (SSEEvent) -> Bool {
        { $0.event == "board-change" && JSONValue.parse($0.data)?["boardId"]?.stringValue == boardId }
    }
}
