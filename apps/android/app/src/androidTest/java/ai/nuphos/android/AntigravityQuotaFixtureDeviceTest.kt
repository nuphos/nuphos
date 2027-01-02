package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.RuntimeChoiceList
import ai.nuphos.android.ui.agent.RuntimeInventory
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Duration
import java.time.Instant

/**
 * #8195: Antigravity meters Gemini apart from Claude and GPT, so a one-line usage says which of them it is about.
 * Every other runtime reads as before. Synthetic data only.
 */
@RunWith(AndroidJUnit4::class)
class AntigravityQuotaFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val team = "507f1f77bcf86cd799439011"
    private val host = RuntimeHost("studio", "Studio Mac", true)
    private val antigravity = AgentRuntime("local_u_studio_antigravity", "antigravity", "Antigravity", "active", "local", local = host)
    private val claude = AgentRuntime("local_u_studio_claude", "claude-code", "Claude Code", "active", "local", local = host)
    private val dark = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true"

    private val resources = InstrumentationRegistry.getInstrumentation().targetContext.resources
    private val limitReached = resources.getString(R.string.agent_limit_reached)
    private fun left(percent: Int) = resources.getString(R.string.agent_percent_left, percent.toString())

    /** The backend's quota answer, served without a network. */
    private fun api(gemini: Int, others: Int) = AgentRuntimeApi("synthetic", team, OkHttpClient.Builder().addInterceptor {
        val resetsAt = Instant.now().plus(Duration.ofHours(3)).toString()
        fun window(id: String, label: String, used: Int) = """{"id":"$id","label":"$label","usedPercent":$used,"resetsAt":"$resetsAt"}"""
        check(it.request().url.encodedPath == "/teams/$team/agent-runtimes/quota") { "unexpected ${it.request().url}" }
        val body = """{"quotas":[
            {"runtimeId":"${antigravity.id}","provider":"antigravity","available":true,"windows":[
                ${window("gemini-5h", "Gemini · 5-hour", gemini)},${window("3p-weekly", "Claude & GPT · Weekly", others)}]},
            {"runtimeId":"${claude.id}","provider":"claude-code","available":true,"windows":[
                ${window("five_hour", "5-hour", 10)},${window("seven_day_opus", "Weekly · Opus", 60)}]}]}"""
        Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
            .body(body.toResponseBody(Http.jsonMedia)).build()
    }.build())

    @Test fun theInventoryNamesTheFamilyThatRanOut() {
        inventory(gemini = 100, others = 100)
        shot("antigravity-runtimes")
        compose.onNodeWithText(limitReached, substring = true).assertTextContains("Gemini · $limitReached · ", substring = true)
        compose.onNodeWithText(limitReached, substring = true, useUnmergedTree = true).assertResetTimeOnOneLine()
        otherRuntimesReadAsBefore()
    }

    /** #9378: the other family running out does not stop the runtime. */
    @Test fun theInventoryNamesTheFamilyWithTheMostLeft() {
        inventory(gemini = 38, others = 100)
        compose.onNodeWithText(left(62), substring = true).assertTextContains("Gemini · ${left(62)} · ", substring = true)
        compose.onNodeWithText(limitReached, substring = true).assertDoesNotExist()
        otherRuntimesReadAsBefore()
    }

    @Test fun theRuntimeMenuNamesTheFamilyWithTheMostLeft() {
        menu(gemini = 4, others = 100)
        shot("antigravity-menu")
        compose.onNodeWithText("Gemini", substring = true, useUnmergedTree = true).assertTextEquals("Gemini · ${left(96)}")
        compose.onNodeWithText(left(40), substring = true, useUnmergedTree = true).assertTextEquals(left(40))
    }

    /** Claude Code's tightest window is its Opus one, which this line has never named. */
    private fun otherRuntimesReadAsBefore() {
        compose.onNodeWithText(left(40), substring = true).assertTextContains("${left(40)} · ", substring = true)
        compose.onNodeWithText("Opus", substring = true).assertDoesNotExist()
    }

    private fun inventory(gemini: Int, others: Int) {
        lateinit var store: RuntimesStore
        val api = api(gemini, others)
        compose.setContent {
            val scope = rememberCoroutineScope()
            store = remember { RuntimesStore(scope, { true }, { listOf(antigravity, claude) }, api::quotas,
                { listOf(RuntimeDevice("studio", "Studio Mac", true, null, "offline", null, null, null, "owner")) }, {}) }
            LaunchedEffect(store) { store.refresh() }
            RuntimeFixtureTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                RuntimeInventory(store, {}, {}, deleteBox = {})
            } }
        }
        compose.waitUntil(5_000) { store.loaded }
        compose.waitUntil(5_000) { compose.onAllNodesWithText(left(40), substring = true).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun menu(gemini: Int, others: Int) {
        val api = api(gemini, others)
        compose.setContent {
            val quotas by produceState(emptyMap<String, RuntimeQuota>()) { value = api.quotas() }
            RuntimeFixtureTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Box(Modifier.padding(16.dp)) { RuntimeChoiceList(listOf(antigravity, claude), antigravity.id, quotas, enabled = true, onSignIn = {}) {} }
            } }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText(left(40), substring = true).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(500) // Platform window/compositor settling, not product loading.
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        listOfNotNull(context.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }
}

/** How the text is laid out on screen. */
internal fun SemanticsNodeInteraction.textLayout(): TextLayoutResult {
    val layouts = mutableListOf<TextLayoutResult>()
    performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
    return layouts.single()
}

/** The usage line is not cut off, its reset time is on one line up to its unit, and TalkBack reads it as it is written. */
internal fun SemanticsNodeInteraction.assertResetTimeOnOneLine() {
    val spoken = fetchSemanticsNode().config[SemanticsProperties.Text].joinToString()
    val layout = textLayout()
    val text = layout.layoutInput.text.text
    val lines = (0 until layout.lineCount).map { text.substring(layout.getLineStart(it), layout.getLineEnd(it)) }
    // Not hasVisualOverflow: this action lays the text out again at the width on offer, so any shorter line reads as overflowing.
    val cut = layout.didOverflowHeight || lines.indices.any {
        layout.isLineEllipsized(it) || layout.getLineRight(it) - layout.getLineLeft(it) > layout.size.width + 0.5f
    }
    assertFalse("The reset is cut off: $lines in ${layout.size}", cut)
    // The last word joiner is right before the last character of the last unit.
    val timeEnd = maxOf(text.indexOfLast(Char::isDigit), text.lastIndexOf('\u2060')) + 1
    assertEquals("The time is split: $lines", layout.getLineForOffset(text.indexOfFirst(Char::isDigit)), layout.getLineForOffset(timeEnd))
    assertFalse("Read aloud with layout characters: $spoken", spoken.any { it == '\u2060' || it == '\u00A0' })
}

/** No line ends inside a word. Only for languages that put spaces between words. */
internal fun SemanticsNodeInteraction.assertWordsWhole() {
    val layout = textLayout()
    val text = layout.layoutInput.text.text
    val split = (0 until layout.lineCount - 1).map { layout.getLineEnd(it) }.filter { text[it - 1].isLetter() && text[it].isLetter() }
    assertTrue("A word is split: ${split.map { text.substring(0, it).takeLast(12) + "|" + text.substring(it).take(12) }}", split.isEmpty())
}
