package ai.nuphos.android.livevoice

import ai.nuphos.android.data.JsonValue
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Gemini Live frames of a voice call, as iOS `LiveVoiceProtocol` builds and reads them. */
class LiveVoiceProtocolTest {
    private val grant = LiveVoiceGrant("call-1", "tok en", "wss://live.example.test/ws/v1?alt=sse", "models/live", "2030-01-01T00:00:00Z")

    @Test fun socketUrlAddsTheTokenAsAQueryParameter() {
        val url = checkNotNull(LiveVoiceProtocol.socketUrl(grant))
        assertEquals("tok en", url.queryParameter("access_token"))
        assertEquals("sse", url.queryParameter("alt"))
        assertEquals("live.example.test", url.host)
    }

    @Test fun socketUrlIsNullForNoUrl() {
        assertNull(LiveVoiceProtocol.socketUrl(grant.copy(websocketUrl = "not a url")))
    }

    @Test fun setupMessageNamesTheModelAndCarriesTheResumptionHandle() {
        val fresh = JsonValue.parse(LiveVoiceProtocol.setupMessage("models/live"))!!
        assertEquals("models/live", fresh["setup"]!!["model"]!!.stringValue)
        assertNull(fresh["setup"]!!["sessionResumption"]!!["handle"])
        val resumed = JsonValue.parse(LiveVoiceProtocol.setupMessage("models/live", "h-1"))!!
        assertEquals("h-1", resumed["setup"]!!["sessionResumption"]!!["handle"]!!.stringValue)
    }

    @Test fun audioMessageIsBase64PcmAt16Khz() {
        val pcm = byteArrayOf(1, 2, 3, 4)
        val audio = JsonValue.parse(LiveVoiceProtocol.audioMessage(pcm))!!["realtimeInput"]!!["audio"]!!
        assertEquals("audio/pcm;rate=16000", audio["mimeType"]!!.stringValue)
        assertEquals(pcm.toList(), Base64.getDecoder().decode(audio["data"]!!.stringValue).toList())
    }

    @Test fun toolResponseCarriesIdNameResponseAndScheduling() {
        val frame = LiveVoiceProtocol.toolResponseMessage(listOf(LiveVoiceFunctionResponse(
            "f1", "ask_nuphos", mapOf("result" to JsonValue.Str("done")), scheduling = "WHEN_IDLE", willContinue = true)))
        val response = JsonValue.parse(frame)!!["toolResponse"]!!["functionResponses"]!!.arrayValue!!.single()
        assertEquals("f1", response["id"]!!.stringValue)
        assertEquals("ask_nuphos", response["name"]!!.stringValue)
        assertEquals("done", response["response"]!!["result"]!!.stringValue)
        assertEquals("WHEN_IDLE", response["scheduling"]!!.stringValue)
        assertEquals(true, response["willContinue"]!!.boolValue)
    }

    @Test fun parseEventsReadsEachKindInOrder() {
        val pcm = Base64.getEncoder().encodeToString(byteArrayOf(9, 8))
        val events = LiveVoiceProtocol.parseEvents("""{
            "setupComplete": {},
            "serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": "$pcm"}}]}, "interrupted": true},
            "toolCall": {"functionCalls": [{"id": "c1", "name": "ask_nuphos", "args": {"request": "hi"}}]},
            "toolCallCancellation": {"ids": ["c0"]},
            "sessionResumptionUpdate": {"resumable": true, "newHandle": "h2"},
            "goAway": {"timeLeft": "10s"},
            "usageMetadata": {"totalTokenCount": 12}
        }""")
        assertEquals(LiveVoiceEvent.Ready, events[0])
        assertEquals(listOf<Byte>(9, 8), (events[1] as LiveVoiceEvent.Audio).pcm.toList())
        assertEquals(LiveVoiceEvent.Interrupted, events[2])
        val call = (events[3] as LiveVoiceEvent.ToolCall).calls.single()
        assertEquals("c1", call.id)
        assertEquals("hi", call.args["request"]!!.stringValue)
        assertEquals(LiveVoiceEvent.ToolCancel(listOf("c0")), events[4])
        assertEquals(LiveVoiceEvent.Resumable("h2"), events[5])
        assertEquals(LiveVoiceEvent.GoAway, events[6])
        assertEquals(12.0, (events[7] as LiveVoiceEvent.Usage).totals.getValue("totalTokenCount"), 0.0)
    }

    @Test fun parseEventsIgnoresWhatItDoesNotKnow() {
        assertTrue(LiveVoiceProtocol.parseEvents("not json").isEmpty())
        assertTrue(LiveVoiceProtocol.parseEvents("[]").isEmpty())
        // A resumption update with no handle, or one that is not resumable, leaves nothing to resume from.
        assertTrue(LiveVoiceProtocol.parseEvents("""{"sessionResumptionUpdate": {"resumable": false, "newHandle": "x"}}""").isEmpty())
        assertTrue(LiveVoiceProtocol.parseEvents("""{"toolCall": {"functionCalls": [{"name": "ask_nuphos"}]}}""").isEmpty())
    }

    @Test fun spokenTextDropsCodeLinksAndMarks() {
        val text = LiveVoiceProtocol.spokenText("# Title\n- **bold** [site](https://example.test)\n```\nrm -rf\n```\n![x](y.png)")
        assertEquals("Title bold site (code in the chat)", text)
    }

    @Test fun spokenTextCutsLongTextAtASentence() {
        val sentence = "This is a sentence. "
        val spoken = LiveVoiceProtocol.spokenText(sentence.repeat(200), limit = 100)
        assertTrue(spoken, spoken.endsWith("sentence. …"))
        assertTrue(spoken.length <= 102)
        assertEquals("short", LiveVoiceProtocol.spokenText("short"))
    }

    @Test fun errorKeepsTheCodeAndFallsBackToTheDefaultMessage() {
        val error = LiveVoiceProtocol.error("voice_minutes_exhausted", null, 402)
        assertTrue(error.isMinutesExhausted)
        assertEquals(LiveVoiceProtocol.DEFAULT_ERROR, error.message)
        assertTrue(LiveVoiceProtocol.error("subscription_required", "x", 402).isSubscriptionRequired)
        assertTrue(LiveVoiceProtocol.error("voice_call_too_long", "x", 400).isCallTooLong)
        assertTrue(LiveVoiceProtocol.error("bot_unavailable", "x", 409).isBotUnavailable)
    }

    @Test fun grantAndUsageParseTheBackendBodies() {
        val grant = LiveVoiceGrant.from(JsonValue.parse("""{"callId":"c","token":"t","websocketUrl":"wss://x.test","model":"m","expiresAt":"2030-01-01T00:00:00Z","remainingSeconds":90}"""))
        assertEquals(90, grant?.remainingSeconds)
        assertNull(LiveVoiceGrant.from(JsonValue.parse("""{"callId":"c"}""")))
        val usage = LiveVoiceUsage.from(JsonValue.parse("""{"available":true,"subscribed":false,"usedSeconds":30,"limitSeconds":600}"""))
        assertNotNull(usage)
        assertEquals(false, usage!!.subscribed)
        assertEquals(600, usage.limitSeconds)
        assertNull(LiveVoiceUsage.from(JsonValue.parse("{}")))
    }
}
