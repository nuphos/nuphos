package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.readaloud.ReadAloud
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.FixMethodOrder
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters

/**
 * Read aloud from the button under a Task reply and under a Bot chat post, with synthetic data and no network.
 * It speaks through the device's text-to-speech engine, so it runs only when opted in (see [before]).
 */
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
@RunWith(AndroidJUnit4::class)
class ReadAloudFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-read-aloud"
    private val team = "507f1f77bcf86cd799439011"
    private val reply = "Here is the **release checklist** you asked for. First, check the build. Then tag it."
    private val originals = mutableMapOf<String, OkHttpClient>()
    private var savedAccess: Any? = null
    private var session: ChatSession? = null
    private var store: AgentStore? = null
    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, value: Any?) {
        val field = target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }
        (field.get(target) as MutableState<Any?>).value = value
    }

    private fun post() =
        """{"id":"p1","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"agent-ops","displayName":"Release ops"},"sentAt":"2026-11-03T09:01:00Z","sourceSessionId":"agent-ops"},"parts":[{"type":"text","text":"Deploy finished. All **twelve** checks passed."}]}"""

    @Before fun before() {
        // It speaks aloud through the device's own voices, which CI emulators may lack, so it runs only when
        // someone opts in: `adb shell am instrument -e readAloudOnDevice true ...` on a device or emulator.
        assumeTrue("Speaks aloud, so it runs only with -e readAloudOnDevice true",
            InstrumentationRegistry.getArguments().getString("readAloudOnDevice") == "true")
        compose.runOnIdle { savedAccess = accessState().value; AiAccess.activate(token); AiAccess.grant(token) }
        val fixture = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent/conversations/chat-a") ->
                    """{"kind":"channel","title":"chat-a","transcriptUpdatedAt":"t1","messageCount":1,"activitySeq":1,"messages":[${post()}]}"""
                path.endsWith("/agent/conversations/agent-ops") -> """{"sessionId":"agent-ops","title":"Release ops","isOwner":true,"messages":[]}"""
                path.endsWith("/agents") -> """{"agents":[{"sessionId":"agent-ops","title":"Release ops"}]}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/read") -> """{"activitySeq":1,"readSeq":1,"unread":false}"""
                else -> null
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (body == null) 503 else 200).message("fixture")
                .body((body ?: """{"error":{"message":"Fixture network unavailable"}}""").toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, fixture)
        }
    }

    @After fun after() {
        if (originals.isEmpty()) return
        compose.runOnIdle {
            ReadAloud.stop()
            ReadAloud.notice = null
            compose.activity.setContent { }
            store?.disposeForConsent()
            accessState().value = savedAccess
            session?.let { (ChatSession::class.java.getDeclaredField("scope").also { f -> f.isAccessible = true }.get(it) as CoroutineScope).cancel() }
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun auth(): AuthSession {
        val app = compose.activity.application as NuphosApplication
        val tokens = TokenStore(object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("read_aloud_fixture_$name", mode)
        })
        val auth = AuthSession(app, tokens)
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        state(auth, "state", AuthSession.State.SignedIn(NuphosUser("read-aloud-fixture", "read@example.test", "Read fixture")))
        return auth
    }

    private fun renderTask(text: String = reply) {
        compose.runOnIdle {
            val store = AgentStore(token, compose.activity).also { this.store = it }
            val session = ChatSession(token, team, "synthetic-task").also { this.session = it }
            state(store, "selectedTeam", Team(team, "Synthetic team"))
            state(session, "loaded", true)
            state(session, "messages", listOf(ChatMessage(id = "reply-1", role = ChatMessage.Role.Assistant, parts = listOf(ChatPart.Text(text = text)))))
            val detail = AgentConversationDetail(isOwner = true, canManage = true, shareable = false, title = "Plan the release")
            ChatSession::class.java.getDeclaredMethod("refreshMetadata", AgentConversationDetail::class.java, Double::class.javaPrimitiveType, Long::class.javaPrimitiveType)
                .also { it.isAccessible = true }.invoke(session, detail, 0.0, 0L)
            @Suppress("UNCHECKED_CAST")
            val sessions = AgentStore::class.java.getDeclaredField("sessions").also { it.isAccessible = true }.get(store) as MutableMap<Any, ChatSession>
            val key = Class.forName("ai.nuphos.android.session.AgentStore\$SessionKey").getDeclaredConstructor(String::class.java, String::class.java)
                .also { it.isAccessible = true }.newInstance(team, "synthetic-task")
            sessions[key] = session
            val auth = auth()
            compose.activity.setContent {
                NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                        ConversationScreen("synthetic-task", false, {}, rememberNavController())
                    }
                }
            }
        }
    }

    private fun renderBotChat() {
        compose.runOnIdle {
            val store = AgentStore(token, object : ContextWrapper(compose.activity) {
                override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("read-aloud-fixture", mode)
            }).also { this.store = it }
            store.acceptMemberships(listOf(Team(team, "Synthetic team")), team)
            val auth = auth()
            compose.activity.setContent {
                NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                        ChannelScreen("chat-a", onBack = {}, onLink = {})
                    }
                }
            }
        }
        compose.waitUntil(8_000) { has("Deploy finished", substring = true) }
    }

    /** UI text in the device language, so the run works on a phone set to any locale. */
    private fun text(id: Int) = compose.activity.getString(id)
    private fun has(text: String, substring: Boolean = false) = compose.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty()
    private fun tagged(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(400)
        val bitmap = inst.uiAutomation.takeScreenshot()
        val file = java.io.File(compose.activity.getExternalFilesDir(null), "read-aloud-$name.png")
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun button() = compose.onNodeWithTag("read-aloud-button", useUnmergedTree = true)

    /** Starts reading from the button under the reply and waits for speech; no notice may explain it away. */
    private fun readFromButton(prefix: String) {
        compose.waitUntil(5_000) { tagged("read-aloud-button") }
        button().assertContentDescriptionEquals(text(R.string.read_aloud))
        shot("$prefix-idle")
        button().performClick()
        compose.waitUntil(15_000) { ReadAloud.state == ReadAloud.State.Speaking || ReadAloud.notice != null }
        assertEquals("No notice while a voice exists: ${ReadAloud.notice}", null, ReadAloud.notice)
        compose.waitUntil(3_000) { tagged("read-aloud-bar") }
        // The same button, in the same place, now stops it.
        button().assertContentDescriptionEquals(text(R.string.read_aloud_stop))
        Thread.sleep(700) // let the press ripple fade so the shot shows the resting icon
        shot("$prefix-reading")
    }

    /** The long-press menu is main's: no Read aloud or Stop reading of the app's own. */
    private fun assertMenuHasNoReadAloud(words: String, name: String) {
        compose.onNodeWithText(words, substring = true).performTouchInput { longClick() }
        compose.waitForIdle()
        Thread.sleep(800)
        assertFalse(has(text(R.string.read_aloud)))
        assertFalse(has(text(R.string.read_aloud_stop)))
        shot(name)
        // A reactable reply opens main's menu; any other reply goes straight to text selection.
        if (has(text(R.string.chats_select_text))) {
            inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            compose.waitUntil(3_000) { !has(text(R.string.chats_select_text)) }
        } else compose.onNodeWithText(words, substring = true).performClick()
        compose.waitForIdle()
    }

    /** The capsule sits in its own row above the transcript, never over the message being read. */
    private fun assertBarClearOf(words: String) {
        compose.waitForIdle()
        val bar = compose.onNodeWithTag("read-aloud-bar", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val text = compose.onNodeWithText(words, substring = true).fetchSemanticsNode().boundsInRoot
        assertTrue("The bar ($bar) covers the message ($text)", bar.bottom <= text.top)
    }

    @Test fun aTaskReplyReadsAloudAndTheBarStopsIt() {
        renderTask()
        compose.waitUntil(5_000) { has("release checklist", substring = true) }
        readFromButton("task")
        compose.onNodeWithText(text(R.string.read_aloud_status)).assertIsDisplayed()
        assertBarClearOf("release checklist")
        compose.onNodeWithTag("read-aloud-stop", useUnmergedTree = true).performClick()
        compose.waitUntil(3_000) { ReadAloud.state == ReadAloud.State.Idle && !tagged("read-aloud-bar") }
        button().assertContentDescriptionEquals(text(R.string.read_aloud))
    }

    @Test fun bTheSameButtonStopsAndTheMenuHasNoReadAloud() {
        // Long enough to still be reading when the menu opens.
        renderTask(reply + " Each step waits for the one before it to finish.".repeat(12))
        compose.waitUntil(5_000) { has("release checklist", substring = true) }
        assertMenuHasNoReadAloud("release checklist", "task-menu")
        readFromButton("task-again")
        assertTrue(ReadAloud.isReading("reply-1"))
        assertMenuHasNoReadAloud("release checklist", "task-menu-reading")
        assertTrue(ReadAloud.isReading("reply-1"))
        button().performClick()
        compose.waitUntil(3_000) { ReadAloud.state == ReadAloud.State.Idle && !tagged("read-aloud-bar") }
        button().assertContentDescriptionEquals(text(R.string.read_aloud))
    }

    @Test fun cABotChatPostReadsAloud() {
        renderBotChat()
        assertMenuHasNoReadAloud("Deploy finished", "bot-menu")
        readFromButton("bot")
        assertBarClearOf("Deploy finished")
        compose.onNodeWithTag("read-aloud-stop", useUnmergedTree = true).performClick()
        compose.waitUntil(3_000) { ReadAloud.state == ReadAloud.State.Idle }
    }

    @Test fun dGoingToTheBackgroundStopsReading() {
        renderTask()
        compose.waitUntil(5_000) { has("release checklist", substring = true) }
        readFromButton("task-background")
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.waitUntil(3_000) { ReadAloud.state == ReadAloud.State.Idle }
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        assertFalse(tagged("read-aloud-bar"))
    }

    @Test fun eAReplyWithNothingToReadSaysSo() {
        renderTask("🎉🎉")
        compose.waitUntil(5_000) { has("🎉🎉", substring = true) }
        compose.waitUntil(5_000) { tagged("read-aloud-button") }
        button().performClick()
        compose.waitUntil(3_000) { tagged("read-aloud-notice") }
        assertTrue(has(text(R.string.read_aloud_nothing)))
        assertEquals(ReadAloud.State.Idle, ReadAloud.state)
        shot("task-nothing")
    }

    @Test fun fAChineseReplyReadsWithAChineseVoiceOrOffersOne() {
        renderTask("這是**發布清單**。請先確認建置，再打上標籤。")
        compose.waitUntil(5_000) { has("發布清單", substring = true) }
        compose.waitUntil(5_000) { tagged("read-aloud-button") }
        shot("task-zh-idle")
        button().performClick()
        compose.waitUntil(15_000) { ReadAloud.state == ReadAloud.State.Speaking || ReadAloud.notice != null }
        val notice = ReadAloud.notice
        if (notice != null) {
            assertTrue("Only a missing voice: $notice", notice is ReadAloud.Notice.NoVoice)
            compose.waitUntil(3_000) { tagged("read-aloud-notice") }
            shot("task-zh-no-voice")
        } else {
            compose.waitUntil(3_000) { tagged("read-aloud-bar") }
            button().assertContentDescriptionEquals(text(R.string.read_aloud_stop))
            Thread.sleep(700)
            shot("task-zh-reading")
        }
    }

    /**
     * Not part of the suite: leaves the Chinese reply on screen for a person to try the button by hand.
     * Run it alone with `-e keepOpen true`; it holds the screen for up to two hours or until the run is stopped.
     */
    @Test fun zKeepTheChineseReplyOpenForAPerson() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("keepOpen") == "true")
        renderTask("這是**發布清單**。請先確認建置，再打上標籤。標籤打好以後，把版本說明貼到頻道，請大家在今天下班前回報測試結果。")
        compose.waitUntil(5_000) { tagged("read-aloud-button") }
        val until = System.currentTimeMillis() + 2 * 60 * 60 * 1000L
        while (System.currentTimeMillis() < until && !compose.activity.isFinishing) Thread.sleep(1_000)
    }

    private fun record(line: String) {
        android.util.Log.i("ReadAloudFixture", line)
        java.io.File(compose.activity.getExternalFilesDir(null), "read-aloud-results.txt").appendText(line + "\n")
    }

    /** The voice the engine would use for [language], or why there is none. */
    private fun voiceFor(language: String): String {
        val ready = java.util.concurrent.CountDownLatch(1)
        var status = android.speech.tts.TextToSpeech.ERROR
        lateinit var tts: android.speech.tts.TextToSpeech
        inst.runOnMainSync { tts = android.speech.tts.TextToSpeech(compose.activity.applicationContext) { status = it; ready.countDown() } }
        ready.await(10, java.util.concurrent.TimeUnit.SECONDS)
        try {
            if (status != android.speech.tts.TextToSpeech.SUCCESS) return "no engine (status $status)"
            val locale = java.util.Locale.forLanguageTag(language)
            val voice = ReadAloud.voice(tts.voices.orEmpty(), locale)
            val available = tts.isLanguageAvailable(locale)
            return "engine=${tts.defaultEngine} voice=${voice?.name ?: "none"} voiceLocale=${voice?.locale?.toLanguageTag()} quality=${voice?.quality} languageAvailable=$available"
        } finally { tts.shutdown() }
    }

    /** Reads [text] from its menu and records whether it spoke, and with which voice, or the notice shown instead. */
    private fun speakOne(name: String, text: String, words: String) {
        renderTask(text)
        compose.waitUntil(5_000) { has(words, substring = true) }
        val language = ai.nuphos.android.readaloud.ReadAloudText.speech(text, android.os.LocaleList.getDefault().toLanguageTags().split(",")).language
        compose.waitUntil(5_000) { tagged("read-aloud-button") }
        button().performClick()
        compose.waitUntil(15_000) { ReadAloud.state == ReadAloud.State.Speaking || ReadAloud.notice != null }
        val notice = ReadAloud.notice
        record("$name language=$language outcome=${notice ?: "speaking"} ${voiceFor(language)}")
        if (notice == null) {
            compose.waitUntil(3_000) { tagged("read-aloud-bar") }
            shot("$name-reading")
            Thread.sleep(2_500)
            compose.onNodeWithTag("read-aloud-stop", useUnmergedTree = true).performClick()
            compose.waitUntil(3_000) { ReadAloud.state == ReadAloud.State.Idle }
        } else {
            compose.waitUntil(3_000) { tagged("read-aloud-notice") }
            shot("$name-notice")
            if (tagged("read-aloud-get-voices")) {
                compose.onNodeWithTag("read-aloud-get-voices", useUnmergedTree = true).performClick()
                Thread.sleep(2_500)
                shot("$name-get-voices")
                record("$name get-voices opened ${inst.uiAutomation.rootInActiveWindow?.packageName}")
                inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
                Thread.sleep(1_000)
            }
        }
        compose.runOnIdle { ReadAloud.stop(); ReadAloud.notice = null }
    }

    @Test fun gEachLanguageSpeaksWithAVoiceOrSaysWhy() {
        speakOne("lang-en", "The build passed. Next, tag the release and tell the team.", "build passed")
        speakOne("lang-zh", "建置已通過。下一步請打上版本標籤，並通知團隊。", "建置已通過")
        speakOne("lang-ja", "ビルドが成功しました。次にリリースにタグを付けて、チームに知らせてください。", "ビルドが成功")
        speakOne("lang-ko", "빌드가 통과했습니다. 다음으로 릴리스에 태그를 달고 팀에 알려 주세요.", "빌드가 통과")
    }

    @Test fun hALongReplyIsCutWithANoticeAndStillReads() {
        val long = "Step one checks the build and the tests before anything ships. ".repeat(110)
        val speech = ai.nuphos.android.readaloud.ReadAloudText.speech(long, listOf("en-US"))
        assertTrue("Longer than the cap: ${long.length}", long.length > ai.nuphos.android.readaloud.ReadAloudText.MAX_CHARACTERS)
        assertTrue(speech.truncated)
        assertTrue(speech.chunks.all { it.length <= ai.nuphos.android.readaloud.ReadAloudText.CHUNK_CHARACTERS })
        record("long chars=${long.length} chunks=${speech.chunks.size} truncated=${speech.truncated} ending=\"${speech.chunks.last().takeLast(80).replace("\n", " ")}\"")
        renderTask(long)
        compose.waitUntil(5_000) { has("Step one", substring = true) }
        readFromButton("long")
        assertBarClearOf("Step one")
        compose.onNodeWithTag("read-aloud-stop", useUnmergedTree = true).performClick()
        compose.waitUntil(3_000) { ReadAloud.state == ReadAloud.State.Idle }
    }
}
