package ai.nuphos.android.livevoice

import ai.nuphos.android.data.JsonValue
import java.time.Instant
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A live voice call end to end, against fakes for the backend, the socket, the audio and the chat. */
@OptIn(ExperimentalCoroutinesApi::class)
class LiveVoiceSessionTest {
    private val ready = """{"setupComplete":{}}"""
    private val oneMinute = "1970-01-01T00:01:00Z"
    private val twoMinutes = "1970-01-01T00:02:00Z"

    private class Rig(scope: TestScope, api: FakeLiveVoiceApi, val mic: Boolean = true, val audio: FakeLiveVoiceAudio = FakeLiveVoiceAudio()) {
        val transport = FakeLiveVoiceTransport()
        val link = FakeLiveVoiceLink()
        var micAsked = 0
        val session = LiveVoiceSession(
            channelId = "channel-1", botName = "Mina", baselinePostIds = setOf("p0"),
            api = api, link = link, transport = transport, audioFactory = { audio },
            requestMicPermission = { micAsked += 1; mic }, scope = scope.backgroundScope,
            now = { Instant.ofEpochMilli(scope.currentTime) })
    }

    private fun TestScope.rig(api: FakeLiveVoiceApi, mic: Boolean = true) = Rig(this, api, mic)

    private fun TestScope.goLive(rig: Rig): FakeLiveVoiceSocket {
        rig.session.start(precheckedSubscribed = true)
        runCurrent()
        val socket = rig.transport.sockets.last()
        socket.open(); runCurrent()
        socket.receive(ready); runCurrent()
        return socket
    }

    private fun sentKinds(socket: FakeLiveVoiceSocket) = socket.sent.mapNotNull { JsonValue.parse(it)?.objectValue?.keys?.single() }

    @Test fun startAsksForTheMicrophoneThenTheBackendThenConnects() = runTest {
        val api = FakeLiveVoiceApi({ grant(expiresAt = twoMinutes) })
        val rig = rig(api)
        val socket = goLive(rig)
        assertEquals(1, rig.micAsked)
        assertEquals("channel-1", api.startedFor)
        assertTrue(rig.audio.started)
        assertEquals("token", socket.url.queryParameter("access_token"))
        assertEquals(listOf("setup"), sentKinds(socket))
        assertEquals(LiveVoicePhase.Listening, rig.session.phase)
        assertNotNull(rig.session.startedAt)
    }

    @Test fun aTeamWithoutASubscriptionEndsBeforeTheMicrophoneIsAsked() = runTest {
        val rig = rig(FakeLiveVoiceApi({ grant() }))
        rig.session.start(precheckedSubscribed = false)
        runCurrent()
        assertEquals(0, rig.micAsked)
        assertEquals(LiveVoiceEnd.SubscriptionRequired, rig.session.endReason)
        assertEquals(LiveVoicePhase.Ended, rig.session.phase)
        assertTrue(rig.transport.sockets.isEmpty())
    }

    @Test fun aDeniedMicrophoneEndsTheCallWithoutTouchingTheBackend() = runTest {
        val api = FakeLiveVoiceApi({ grant() })
        val rig = rig(api, mic = false)
        rig.session.start()
        runCurrent()
        assertEquals(LiveVoiceEnd.MicrophoneDenied, rig.session.endReason)
        assertNull(api.startedFor)
    }

    @Test fun theBackendsRefusalsBecomeTheirEndReasons() = runTest {
        val cases = mapOf(
            "subscription_required" to LiveVoiceEnd.SubscriptionRequired, "voice_minutes_exhausted" to LiveVoiceEnd.Minutes,
            "voice_call_too_long" to LiveVoiceEnd.Limit, "bot_unavailable" to LiveVoiceEnd.BotUnavailable)
        for ((code, reason) in cases) {
            val rig = rig(FakeLiveVoiceApi({ throw LiveVoiceProtocol.error(code, "no", 402) }))
            rig.session.start(); runCurrent()
            assertEquals(code, reason, rig.session.endReason)
        }
        val other = rig(FakeLiveVoiceApi({ throw LiveVoiceProtocol.error("x", "Try later", 500) }))
        other.session.start(); runCurrent()
        assertEquals(LiveVoiceEnd.Failed("Try later"), other.session.endReason)
    }

    @Test fun anAudioFailureEndsTheCallAndTellsTheBackend() = runTest {
        val api = FakeLiveVoiceApi({ grant() })
        val rig = Rig(this, api, audio = FakeLiveVoiceAudio(failToStart = true))
        rig.session.start(); runCurrent()
        assertTrue(rig.session.endReason is LiveVoiceEnd.Failed)
        assertEquals(listOf("call-1"), api.ended.map { it.first })
        assertTrue(rig.transport.sockets.isEmpty())
    }

    @Test fun microphoneAudioGoesUpOnlyWhileLiveAndNotMuted() = runTest {
        val rig = rig(FakeLiveVoiceApi({ grant(expiresAt = twoMinutes) }))
        rig.session.start(); runCurrent()
        val socket = rig.transport.sockets.single()
        rig.audio.onAudio(byteArrayOf(1)); runCurrent()
        assertTrue("nothing goes up before setup completes", socket.sent.isEmpty())
        socket.open(); runCurrent(); socket.receive(ready); runCurrent()
        rig.audio.onAudio(byteArrayOf(1)); runCurrent()
        rig.session.toggleMute()
        assertTrue(rig.audio.isMuted)
        rig.audio.onAudio(byteArrayOf(2)); runCurrent()
        assertEquals(listOf("setup", "realtimeInput"), sentKinds(socket))
    }

    @Test fun theModelsVoiceIsPlayedAndSpeakingOverItClearsIt() = runTest {
        val rig = rig(FakeLiveVoiceApi({ grant(expiresAt = twoMinutes) }))
        val socket = goLive(rig)
        socket.receive("""{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"AQI="}}]}}}""")
        runCurrent()
        assertEquals(1, rig.audio.played.size)
        rig.audio.onPlaybackChange(true); runCurrent()
        assertEquals(LiveVoicePhase.Speaking, rig.session.phase)
        socket.receive("""{"serverContent":{"interrupted":true}}""")
        rig.audio.onPlaybackChange(false); runCurrent()
        assertEquals(1, rig.audio.cleared)
        assertEquals(LiveVoicePhase.Listening, rig.session.phase)
    }

    @Test fun anAskNuphosCallPostsTheRequestAndSpeaksTheBotsReply() = runTest {
        val rig = rig(FakeLiveVoiceApi({ grant(expiresAt = "1970-01-01T01:00:00Z") }))
        val socket = goLive(rig)
        socket.receive("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_nuphos","args":{"request":"Summarise today"}}]}}""")
        runCurrent()
        val (messageId, text) = rig.link.posted.single()
        assertEquals("Summarise today", text)
        assertEquals(LiveVoicePhase.Thinking, rig.session.phase)
        assertEquals("Summarise today", rig.session.activeRequestText)
        rig.link.posts = listOf(userPost(messageId, text), botPost("b1", "Three **things** happened.", replyTo = messageId))
        advanceTimeBy(4_001); runCurrent()
        val response = socket.sent.map { JsonValue.parse(it)!! }.last { it["toolResponse"] != null }["toolResponse"]!!["functionResponses"]!!.arrayValue!!.single()
        assertEquals("c1", response["id"]!!.stringValue)
        assertEquals("Three things happened.", response["response"]!!["result"]!!.stringValue)
        assertEquals(LiveVoicePhase.Listening, rig.session.phase)
        assertNull(rig.session.activeRequestText)
    }

    @Test fun aReplyThatArrivesWhileReconnectingWaitsInTheOutbox() = runTest {
        val api = FakeLiveVoiceApi({ grant(expiresAt = "1970-01-01T01:00:00Z") }, { grant(expiresAt = "1970-01-01T02:00:00Z") })
        val rig = rig(api)
        val first = goLive(rig)
        first.receive("""{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_nuphos","args":{"request":"Hi"}}]}}""")
        runCurrent()
        first.drop(); runCurrent()
        assertEquals(LiveVoicePhase.Reconnecting, rig.session.phase)
        val (id, text) = rig.link.posted.single()
        rig.link.posts = listOf(userPost(id, text), botPost("b1", "Hello there.", replyTo = id))
        advanceTimeBy(4_001); runCurrent()
        val second = rig.transport.sockets.last()
        assertFalse(second === first)
        assertTrue("held until the new connection is ready", second.sent.none { it.contains("toolResponse") })
        second.open(); runCurrent(); second.receive(ready); runCurrent()
        assertTrue(second.sent.any { it.contains("toolResponse") })
    }

    @Test fun theTokenIsRenewedTwentySecondsBeforeItExpires() = runTest {
        val api = FakeLiveVoiceApi({ grant("call-1", oneMinute) }, { grant("call-1", "1970-01-01T00:03:00Z") })
        val rig = rig(api)
        val first = goLive(rig)
        advanceTimeBy(39_000); runCurrent()
        assertEquals(0, api.renews)
        advanceTimeBy(1_500); runCurrent()
        assertEquals(1, api.renews)
        assertTrue(first.closed)
        assertEquals(2, rig.transport.sockets.size)
        assertEquals(LiveVoicePhase.Reconnecting, rig.session.phase)
        val second = rig.transport.sockets.last()
        second.open(); runCurrent(); second.receive(ready); runCurrent()
        assertEquals(LiveVoicePhase.Listening, rig.session.phase)
    }

    @Test fun aRenewalThatGrantsNoMoreTimeRunsOutTheCurrentTokenThenEnds() = runTest {
        val api = FakeLiveVoiceApi({ grant("call-1", oneMinute) }, { grant("call-1", oneMinute) })
        val rig = rig(api)
        val socket = goLive(rig)
        advanceTimeBy(41_000); runCurrent()
        assertTrue("the socket stays open until the token runs out", rig.session.isActive && !socket.closed)
        advanceTimeBy(20_000); runCurrent()
        assertEquals(LiveVoiceEnd.Limit, rig.session.endReason)
        assertTrue(socket.closed)
        assertEquals(listOf("call-1"), api.ended.map { it.first })
    }

    @Test fun aGoAwayRenewsAtOnce() = runTest {
        val api = FakeLiveVoiceApi({ grant("call-1", "1970-01-01T01:00:00Z") }, { grant("call-1", "1970-01-01T02:00:00Z") })
        val rig = rig(api)
        val socket = goLive(rig)
        socket.receive("""{"goAway":{}}"""); runCurrent()
        assertEquals(1, api.renews)
        assertEquals(2, rig.transport.sockets.size)
    }

    @Test fun theCallGivesUpAfterTheThirdDropInARow() = runTest {
        var renewals = 0
        val api = FakeLiveVoiceApi({ grant("call-1", "1970-01-01T01:00:00Z") }, { renewals += 1; grant("call-1", "1970-01-01T0${1 + renewals}:00:00Z") })
        val rig = rig(api)
        var socket = goLive(rig)
        repeat(2) {
            socket.drop(); runCurrent()
            assertTrue(rig.session.isActive)
            socket = rig.transport.sockets.last()
        }
        socket.drop(); runCurrent()
        assertTrue(rig.session.endReason is LiveVoiceEnd.Failed)
        assertEquals(LiveVoicePhase.Ended, rig.session.phase)
    }

    @Test fun endingReportsTheUsageOnceAndStopsTheAudio() = runTest {
        val api = FakeLiveVoiceApi({ grant(expiresAt = twoMinutes) })
        val rig = rig(api)
        val socket = goLive(rig)
        socket.receive("""{"usageMetadata":{"totalTokenCount":10}}"""); socket.receive("""{"usageMetadata":{"totalTokenCount":5}}""")
        runCurrent()
        rig.session.end(); rig.session.end(); runCurrent()
        assertEquals(LiveVoiceEnd.User, rig.session.endReason)
        assertTrue(rig.audio.stopped && socket.closed)
        assertEquals(1, api.ended.size)
        assertEquals(15.0, api.ended.single().second!!.getValue("totalTokenCount"), 0.0)
    }

    @Test fun framesFromAnOldConnectionAreIgnored() = runTest {
        val api = FakeLiveVoiceApi({ grant("call-1", "1970-01-01T01:00:00Z") }, { grant("call-1", "1970-01-01T02:00:00Z") })
        val rig = rig(api)
        val first = goLive(rig)
        first.receive("""{"goAway":{}}"""); runCurrent()
        val second = rig.transport.sockets.last()
        first.drop(); runCurrent()
        assertEquals("a stale close does not count as a drop", 1, api.renews)
        assertFalse(second.closed)
    }

    @Test fun partitionKeepsOldPostsAndHoldsTheCallPeriodOnes() {
        val posts = listOf(botPost("a", "1"), botPost("b", "2"), botPost("c", "3"))
        assertEquals(posts to 0, LiveVoiceSession.partitionPosts(posts, setOf("b"), callActive = false))
        assertEquals(posts.take(2) to 1, LiveVoiceSession.partitionPosts(posts, setOf("a", "b"), callActive = true))
        assertEquals(posts to 0, LiveVoiceSession.partitionPosts(posts, setOf("c"), callActive = true))
        assertEquals(emptyList<Any>() to 3, LiveVoiceSession.partitionPosts(posts, emptySet(), callActive = true))
    }
}
