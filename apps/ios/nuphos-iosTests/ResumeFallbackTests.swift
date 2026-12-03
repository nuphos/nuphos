import Foundation
import Testing
@testable import nuphos_ios

/// The reconnect decisions `ChatSession.runTurn` makes, replayed step by step.
enum ResumeFallbackTests {
    @Test static func run() {
        recoversAFirstSendThatNeverArrived()
        startsOverOnlyOnce()
        keepsARunThatAlreadyStreamed()
        leavesANativeStreamGoneAlone()
        keepsAReplyTheServerAlreadyStored()
        followsARunThatIsStillLive()
        resendsWhenNothingAnswersTheTurn()
        print("Resume fallback passed")
    }

    static let conversationNotFound = #"{"error":{"code":"not_found","message":"Conversation not found"}}"#
    static let streamNotResumable = #"{"error":{"code":"stream_not_resumable","message":"gone"}}"#

    /// #979: the first send fails in transit, the reconnect resumes a run the
    /// server never stored and gets 404, and the turn is sent again fresh.
    private static func recoversAFirstSendThatNeverArrived() {
        var fallback = ResumeFallback()
        #expect(!ResumeFallback.resumes(explicit: false, reconnects: 0, framesReceived: 0), "the first send starts the turn")

        // The first POST never reached the backend: runTurn counts a reconnect.
        let resumed = ResumeFallback.resumes(explicit: false, reconnects: 1, framesReceived: 0)
        #expect(resumed, "a reconnect resumes the run")

        // #expect captures its operands immutably, so each mutating call is made first.
        let fresh = fallback.sendsFresh(status: 404, body: conversationNotFound, resumed: resumed, framesReceived: 0, explicit: false, nativeRuntime: true)
        #expect(fresh, "a reconnect that finds no conversation sends the turn again fresh")
    }

    /// A fresh send that again finds no conversation surfaces the error.
    private static func startsOverOnlyOnce() {
        var fallback = ResumeFallback()
        let first = fallback.sendsFresh(status: 404, body: conversationNotFound, resumed: true, framesReceived: 0, explicit: false, nativeRuntime: true)
        #expect(first)
        let second = fallback.sendsFresh(status: 404, body: conversationNotFound, resumed: true, framesReceived: 0, explicit: false, nativeRuntime: true)
        #expect(!second, "the fresh start happens at most once per turn")
    }

    /// A 404 after frames arrived, or on an explicit resume, is a real error.
    private static func keepsARunThatAlreadyStreamed() {
        var fallback = ResumeFallback()
        let afterFrames = fallback.sendsFresh(status: 404, body: conversationNotFound, resumed: true, framesReceived: 3, explicit: false, nativeRuntime: false)
        #expect(!afterFrames)
        let explicitResume = fallback.sendsFresh(status: 404, body: conversationNotFound, resumed: true, framesReceived: 0, explicit: true, nativeRuntime: false)
        #expect(!explicitResume)
        let notResumed = fallback.sendsFresh(status: 404, body: conversationNotFound, resumed: false, framesReceived: 0, explicit: false, nativeRuntime: false)
        #expect(!notResumed)
        let runtimeGone = fallback.sendsFresh(status: 404, body: #"{"error":{"code":"runtime_not_found"}}"#, resumed: true, framesReceived: 0, explicit: false, nativeRuntime: false)
        #expect(!runtimeGone)
    }

    /// A gone stream starts over on the Nuphos runtime only: a Claude Code /
    /// Codex runtime may already hold the message.
    private static func leavesANativeStreamGoneAlone() {
        var nuphos = ResumeFallback()
        let onNuphos = nuphos.sendsFresh(status: 409, body: streamNotResumable, resumed: true, framesReceived: 0, explicit: false, nativeRuntime: false)
        #expect(onNuphos)
        var native = ResumeFallback()
        let onNative = native.sendsFresh(status: 409, body: streamNotResumable, resumed: true, framesReceived: 0, explicit: false, nativeRuntime: true)
        #expect(!onNative)
    }

    private static let question = ChatMessage(id: "u1", role: .user, parts: [])
    private static let earlier = [ChatMessage(id: "u0", role: .user, parts: []), ChatMessage(id: "a0", role: .assistant, parts: [])]

    /// The turn ended while the stream was down: the stored reply is used, and
    /// the question is not asked again.
    private static func keepsAReplyTheServerAlreadyStored() {
        let stored = earlier + [question, ChatMessage(id: "a1", role: .assistant, parts: [])]
        #expect(
            ResumeFallback.afterStreamGone(stored: stored, activeRun: nil, sent: "u1") == .replied,
            "a stored reply to the turn's message is never asked for again"
        )
    }

    /// The run is still going on the server: attach to it.
    private static func followsARunThatIsStillLive() {
        #expect(
            ResumeFallback.afterStreamGone(stored: earlier + [question], activeRun: "s2", sent: "u1") == .follow("s2"),
            "a live run is followed, not started again"
        )
    }

    /// Nothing on the server answers the turn: it is sent once more.
    private static func resendsWhenNothingAnswersTheTurn() {
        let local = earlier + [question]
        #expect(ResumeFallback.afterStreamGone(stored: local, activeRun: nil, sent: "u1") == .resend, "a stored question with no reply is sent again")
        #expect(ResumeFallback.afterStreamGone(stored: earlier, activeRun: nil, sent: "u1") == .resend, "a question the server never stored is sent again")
        // Even a reply already visible locally must never be requested twice.
        let shown = local + [ChatMessage(id: "a1", role: .assistant, parts: [])]
        #expect(ResumeFallback.afterStreamGone(stored: shown, activeRun: nil, sent: "u1") == .replied)
        var fallback = ResumeFallback()
        let first = fallback.sendsFresh(status: 409, body: streamNotResumable, resumed: true, framesReceived: 0, explicit: false, nativeRuntime: false)
        #expect(first)
        let second = fallback.sendsFresh(status: 409, body: streamNotResumable, resumed: true, framesReceived: 0, explicit: false, nativeRuntime: false)
        #expect(!second, "only once per turn")
    }
}
