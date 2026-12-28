package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.data.ComputerUpdate.Agent
import ai.nuphos.android.data.ComputerUpdate.Update
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.RuntimeInventory
import ai.nuphos.android.ui.agent.computerSoftware
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * A computer's software on the Runtimes page (#7042), through the page's own wiring with synthetic
 * callbacks: no HTTP client, credentials or real computer.
 */
@RunWith(AndroidJUnit4::class)
class ComputerSoftwareFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val dark = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true"
    private var access: String? = "owner"
    /** What the next status read reports. */
    @Volatile private var update = Update("1.4.0", "1.5.0", listOf(Agent("claude-code", "2.0.1", "2.0.3"), Agent("codex", "0.9.0", "0.9.0"),
        Agent("grok", "0.1.0", "0.2.0")), listOf("all", "runtime", "claude-code", "codex"))
    @Volatile private var refusal: Exception? = null
    /** What the host does once an Update is asked, before the next read. */
    private var onUpdate: suspend (String) -> Unit = {}
    private val asked = mutableListOf<Pair<String, String>>()
    private val runtime = AgentRuntime("rt-mac", "claude-code", "Synthetic Claude", "active", "local", local = RuntimeHost("mac", "Synthetic Mac", true))
    private var devices: List<RuntimeDevice>? = null
    private var catalog = listOf(runtime)
    private val opened = mutableListOf<String>()
    /** Moves the store's clock past its five minutes. */
    @Volatile private var ahead = 0L
    private lateinit var software: ComputerSoftwareStore
    private lateinit var runtimes: RuntimesStore

    private fun render() {
        compose.setContent {
            val scope = rememberCoroutineScope()
            runtimes = remember { RuntimesStore(scope, { true }, { catalog }, { emptyMap() },
                { devices ?: listOf(RuntimeDevice("mac", "Synthetic Mac", true, null, "offline", null, null, null, access)) }, {}) }
            software = remember { ComputerSoftwareStore({ true }, { update }, { id, target ->
                refusal?.let { throw it }
                asked += id to target
                onUpdate(target)
            }, {}, { System.currentTimeMillis() + ahead }) }
            LaunchedEffect(runtimes) { runtimes.refresh() }
            RuntimeFixtureTheme(dark) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    val entry = computerSoftware(software, runtimes, { true }, scope)
                    RuntimeInventory(runtimes, {}, deleteBox = {}, onDesktop = { opened += it }, software = entry.chip, onRefresh = entry.refresh, restarting = entry.restarting,
                        updating = entry.updating)
                }
            }
        }
        compose.waitUntil(5_000) { runtimes.loaded }
        // The first read follows the device list; each test then asserts what it shows.
        runCatching { compose.waitUntil(3_000) { software.updates.isNotEmpty() } }
        compose.waitForIdle()
    }

    private fun open() {
        compose.onNodeWithTag("software-device:mac", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("software-sheet").assertIsDisplayed()
    }

    private fun state(text: String) = compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("software-state") and hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty() }

    private fun shot(name: String) {
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(500) // Platform window and sheet settling, not product loading.
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val file = (if (dark) "dark-" else "light-") + name
        val shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        listOfNotNull(context.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, file).outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }

    @Test fun aManagerUpdatesOneCli() {
        onUpdate = { target -> update = update.copy(agents = update.agents.map { if (it.provider == target) it.copy(updating = true) else it }) }
        render()
        compose.onNodeWithText("Update").assertIsDisplayed()
        shot("software-chip.png")
        open()
        // The page behind the sheet also names its Claude Code runtime.
        val inSheet = hasAnyAncestor(hasTestTag("software-sheet"))
        compose.onNode(hasText("Software on this computer") and inSheet).assertIsDisplayed()
        compose.onNode(hasText("Nuphos runtime") and inSheet).assertIsDisplayed()
        compose.onNode(hasText("Claude Code") and inSheet).assertIsDisplayed()
        compose.onNode(hasText("Codex") and inSheet).assertIsDisplayed()
        compose.onNodeWithText("Grok Build").assertDoesNotExist()
        compose.onNodeWithText("2.0.1 → 2.0.3").assertIsDisplayed()
        shot("software-sheet.png")
        compose.onNodeWithTag("update-claude-code").performClick()
        compose.onNodeWithText("Update Claude Code?").assertIsDisplayed()
        shot("software-confirm.png")
        compose.onNodeWithTag("software-confirm").performClick()
        compose.waitUntil(5_000) { asked == listOf("rt-mac" to "claude-code") }
        state("Restarting Claude Code…")
        compose.onNodeWithText("Installing 2.0.3…").assertIsDisplayed()
        shot("software-cli-restarting.png")
        // The page's poll sees it come back.
        update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(currentVersion = "2.0.3", updating = false) else it })
        state("Claude Code updated")
        compose.onNodeWithText("2.0.3 · Updated").assertIsDisplayed()
        shot("software-cli-updated.png")
    }

    @Test fun aPressedUpdateShowsBeforeTheServerAnswers() {
        // A slow connection: the request to update is still on its way.
        val answer = CompletableDeferred<Unit>()
        onUpdate = { answer.await() }
        render()
        open()
        compose.onNodeWithTag("update-claude-code").performClick()
        compose.onNodeWithTag("software-confirm").performClick()
        compose.waitUntil(5_000) { asked == listOf("rt-mac" to "claude-code") }
        shot("software-cli-sent.png")
        compose.onNodeWithText("Installing 2.0.3…").assertIsDisplayed()
        state("Restarting Claude Code…")
        compose.onNodeWithTag("update-runtime").assertIsNotEnabled()
        answer.complete(Unit)
    }

    @Test fun anUpdateAskedHereIsFollowedAfterTheSheetCloses() {
        onUpdate = { update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(updating = true) else it }) }
        render()
        open()
        compose.onNodeWithTag("update-claude-code").performClick()
        compose.onNodeWithTag("software-confirm").performClick()
        compose.waitUntil(5_000) { ComputerUpdate.updating(software.updates["mac"])?.id == "claude-code" }
        androidx.test.espresso.Espresso.pressBack()
        // Both the computer's entry and its Claude Code row say so.
        compose.onNode(hasText("Updating…") and hasTestTag("software-device:mac")).assertIsDisplayed()
        reads("rt-mac", "Updating…")
        update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(currentVersion = "2.0.3", updating = false) else it })
        compose.waitUntil(8_000) { ComputerUpdate.updating(software.updates["mac"]) == null }
        compose.onNodeWithText("Update").assertIsDisplayed()
        reads("rt-mac", null)
    }

    @Test fun updatingNuphosRestartsItUntilItIsBack() {
        render()
        open()
        compose.onNodeWithTag("update-runtime").performClick()
        compose.onNodeWithText("Update Nuphos runtime?").assertIsDisplayed()
        compose.onNodeWithText("Update and restart").performClick()
        state("Updating, restarting…")
        compose.onNodeWithTag("update-claude-code").assertIsNotEnabled()
        shot("software-runtime-restarting.png")
        update = update.copy(currentVersion = "1.5.0")
        compose.waitUntil(8_000) { software.restarts.isEmpty() }
        compose.onNodeWithTag("update-claude-code").assertIsEnabled()
    }

    /** Whoever the computer is shared with updates it (#7535). */
    @Test fun aMemberItIsSharedWithUpdatesIt() {
        access = "use"
        render()
        open()
        compose.onNodeWithTag("update-runtime").assertExists()
        compose.onNodeWithTag("update-claude-code").assertIsEnabled()
        compose.onNodeWithText("Ask whoever manages this computer to update it.").assertDoesNotExist()
        shot("software-member.png")
    }

    @Test fun anOlderBackendOffersNoUpdate() {
        update = update.copy(targets = null)
        render()
        open()
        compose.onNodeWithTag("update-runtime").assertDoesNotExist()
        compose.onNodeWithTag("update-claude-code").assertDoesNotExist()
        compose.onNodeWithTag("software-footnote").assertDoesNotExist()
    }

    @Test fun upToDateShowsAChevronAndSaysSo() {
        update = Update("1.5.0", "1.5.0", listOf(Agent("claude-code", "2.0.3", "2.0.3")), listOf("all", "runtime", "claude-code"))
        render()
        compose.onNodeWithContentDescription("Software").assertIsDisplayed()
        open()
        state("Up to date")
        shot("software-up-to-date.png")
    }

    /** Claude Code's last update failed, for [reason] as the computer reported it. */
    private fun failedUpdate(reason: String) {
        update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(error = reason) else it })
        render()
        open()
        state("Couldn't update Claude Code")
    }

    /** The state's body is [reason] word for word, then what was not affected. */
    private fun saysWhy(reason: String) = compose.onNode(hasText(reason, substring = true) and hasAnyAncestor(hasTestTag("software-state")), useUnmergedTree = true)
        .assertTextEquals("$reason\nOther CLIs, Nuphos and Tasks on other CLIs were not affected.")

    /** Claude Code's row says exactly [caption] under its name. */
    private fun rowSays(caption: String) {
        compose.onNode(hasText(caption) and hasAnyAncestor(hasTestTag("software-claude-code")), useUnmergedTree = true).assertExists()
    }

    /** The open sheet reads the computer again: Claude Code is on [current], and its last update failed for [reason]. */
    private fun reports(current: String?, reason: String) {
        update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(currentVersion = current, error = reason) else it })
        runBlocking { software.load(softwareTargets(runtimeGroups(runtimes.runtimes, runtimes.devices))) }
        compose.waitForIdle()
    }

    @Test fun aFailedUpdateSaysWhatTheComputerReported() {
        // As long as a computer reports it: three lines of npm's own, 500 characters at most.
        val reason = "npm error code EACCES\nnpm error syscall mkdir\n" + "npm error path /usr/local/lib/node_modules/@anthropic-ai/claude-code ".repeat(7).take(450).trim()
        failedUpdate(reason)
        compose.onNodeWithTag("software-state").performScrollTo()
        shot("software-cli-failed.png")
        val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        saysWhy(reason).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(results) }
        val layout = results.single()
        assertTrue("the whole reason is drawn", !layout.didOverflowHeight && (0 until layout.lineCount).none(layout::isLineEllipsized))
        compose.onNodeWithTag("update-claude-code").performScrollTo().assertTextEquals("Retry").assertIsEnabled()
    }

    /** The computer's own words when npm had nothing newer: they name the version, so the sheet doesn't again. */
    @Test fun aFailedUpdateNamesTheVersionOnce() {
        val reason = "Claude Code is still 2.0.1: npm on this computer found nothing newer. Check its npm registry and release-age settings."
        failedUpdate(reason)
        saysWhy(reason)
        shot("software-cli-nothing-newer.png")
        val said = compose.onAllNodes(hasAnyAncestor(hasTestTag("software-sheet")), useUnmergedTree = true).fetchSemanticsNodes()
            .flatMap { it.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.Text).orEmpty() }.joinToString("\n")
        assertEquals(said, 1, Regex("is still").findAll(said).count())
        rowSays("Couldn't update")
        listOf("It stays on 0.16.1.", "0.16.1", "claude-code@0.16.1 failed", "on v0.16.1, not newer", "目前是0.16.1。").forEach {
            reports("0.16.1", it)
            saysWhy(it)
            rowSays("Couldn't update")
        }
    }

    /** npm's words name no version, so the row says which one it is still on. */
    @Test fun aFailedUpdateShowsTheVersionItsReasonLeavesOut() {
        val reason = "npm error code ECONNREFUSED\nnpm error syscall connect\nnpm error errno ECONNREFUSED"
        failedUpdate(reason)
        saysWhy(reason)
        shot("software-cli-failed-version.png")
        rowSays("2.0.1 · Couldn't update")
    }

    /** Another version that only looks like it does not name it. */
    @Test fun aFailedUpdateIsNotNamedByASimilarVersion() {
        failedUpdate("npm error code ECONNREFUSED")
        listOf("0.16.10", "10.16.1", "1.0.16.1", "0.16.1.4", "0.16.1-beta.1", "0.16.1+5", "0x16x1").forEach {
            val reason = "Claude Code is still $it: npm on this computer found nothing newer."
            reports("0.16.1", reason)
            saysWhy(reason)
            rowSays("0.16.1 · Couldn't update")
        }
    }

    @Test fun aFailedUpdateOnAnUnknownVersionShowsNone() {
        failedUpdate("npm error code ECONNREFUSED")
        listOf(null, "").forEach {
            reports(it, "npm error code EACCES")
            saysWhy("npm error code EACCES")
            rowSays("Couldn't update")
        }
    }

    /** A computer away reports nothing, so its last read is not shown as the version it is on now. */
    @Test fun aFailedUpdateShowsNoVersionWhileOffline() {
        twoBoxes()
        failedUpdate("npm error code ECONNREFUSED")
        goesOffline()
        state("Computer offline")
        rowSays("Couldn't update")
    }

    @Test fun aFailedUpdateWithNoReasonSaysToTryAgain() {
        failedUpdate("")
        state("Claude Code is still 2.0.1. Other CLIs, Nuphos and Tasks on other CLIs were not affected. Try again.")
        // That line names the version, so the row doesn't.
        rowSays("Couldn't update")
    }

    @Test fun aRefusalShowsTheServersMessage() {
        refusal = RuntimeHttpFailure(403, "forbidden", "Only whoever manages this computer can update it.")
        render()
        open()
        compose.onNodeWithTag("update-claude-code").performClick()
        compose.onNodeWithTag("software-confirm").performClick()
        compose.onNodeWithText("Couldn't update").assertIsDisplayed()
        compose.onNodeWithText("Only whoever manages this computer can update it.").assertIsDisplayed()
    }

    /** Two Boxes the viewer owns, so each has Desktop, New runtime and Delete computer; one read serves both. */
    private fun twoBoxes() {
        val gb = 1_073_741_824.0
        fun box(id: String, label: String) = RuntimeDevice(id, label, true, RuntimeDevice.Box("running"), "live", 24.0,
            RuntimeDevice.Capacity(6 * gb, 8 * gb), RuntimeDevice.Capacity(42 * gb, 100 * gb), "owner", "desk-$id")
        devices = listOf(box("mac", "Synthetic Box"), box("other", "Other Box"))
        catalog = listOf(runtime, runtime.copy(id = "rt-other", local = RuntimeHost("other", "Other Box", true)))
    }

    private fun list() = compose.onNodeWithTag("runtime-inventory")

    /** Desktop, New runtime and Delete computer on each Box: [mac]'s, then the other's, which nothing here holds. */
    private fun actions(mac: Boolean) {
        listOf("mac" to mac, "other" to true).forEach { (id, enabled) ->
            listOf("new-runtime-$id", "delete-box-$id").forEach { tag ->
                list().performScrollToNode(hasTestTag(tag))
                compose.onNodeWithTag(tag).performScrollTo().also { if (enabled) it.assertIsEnabled() else it.assertIsNotEnabled() }
            }
            // Desktop has no tag of its own: it is the one in the same card.
            val desktop = compose.onAllNodes(hasText("Desktop") and hasClickAction() and hasAnySibling(hasTestTag("new-runtime-$id")))
            desktop.assertCountEquals(1)
            opened.clear()
            desktop[0].performScrollTo().also { if (enabled) it.assertIsEnabled() else it.assertIsNotEnabled() }.performClick()
            compose.runOnIdle { assertEquals("Desktop on $id", if (enabled) listOf("desk-$id") else emptyList<String>(), opened.toList()) }
        }
    }

    private fun updateHere(row: String) {
        list().performScrollToNode(hasTestTag("software-device:mac"))
        open()
        compose.onNodeWithTag("update-$row").performScrollTo().performClick()
        compose.onNodeWithTag("software-confirm").performClick()
        compose.waitUntil(5_000) { asked == listOf("rt-mac" to row) }
        compose.waitForIdle()
        androidx.test.espresso.Espresso.pressBack()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("software-sheet").fetchSemanticsNodes().isEmpty() }
    }

    /** The state on a runtime's row, and none of the others; null for none at all. */
    private fun reads(id: String, state: String?) {
        list().performScrollToNode(hasTestTag("runtime-row-$id"))
        listOf("Updating…", "Offline", "Disabled", "Signed out", "Deleting").forEach {
            compose.onNodeWithTag("runtime-row-$id").assert(if (it == state) hasText(it) else !hasText(it))
        }
    }

    /** [twoBoxes], with a signed-out Claude Code, a disabled Codex and a Grok Build being deleted on the first. */
    private fun rowStates() {
        twoBoxes()
        catalog = listOf(runtime.copy(signedIn = false), runtime.copy(id = "rt-codex", provider = "codex", status = "disabled"),
            runtime.copy(id = "rt-gone", provider = "grok", deleting = true)) + catalog.filter { it.id == "rt-other" }
    }

    /** What the next catalog and device reads say of the first Box. */
    private fun online(on: Boolean) {
        devices = devices!!.map { if (it.id == "mac") it.copy(online = on) else it }
        catalog = catalog.map { if (it.local?.deviceId == "mac") it.copy(local = it.local?.copy(online = on)) else it }
    }

    private fun goesOffline() {
        online(false)
        compose.runOnIdle { runtimes.refresh() }
        compose.waitUntil(5_000) { runtimes.devices.any { it.id == "mac" && !it.online } }
    }

    @Test fun aCliUpdateShowsOnThatRuntimesRowOnly() {
        onUpdate = { update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(updating = true) else it }) }
        rowStates()
        render()
        reads("rt-mac", "Signed out")
        updateHere("claude-code")
        reads("rt-mac", "Updating…")
        shot("software-row-cli-updating.png")
        reads("rt-codex", "Disabled")
        reads("rt-gone", "Deleting")
        reads("rt-other", null)
        update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(currentVersion = "2.0.3", updating = false) else it })
        compose.waitUntil(8_000) { ComputerUpdate.updating(software.updates["mac"]) == null }
        reads("rt-mac", "Signed out")
    }

    /** A computer that drops mid-update reports nothing, so its last read still says installing (#8080). */
    @Test fun aComputerThatDropsMidUpdateSaysOffline() {
        onUpdate = { update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(updating = true) else it }) }
        rowStates()
        render()
        updateHere("claude-code")
        goesOffline()
        list().performScrollToIndex(0)
        open()
        shot("software-offline-mid-update.png")
        state("Computer offline")
        compose.onNodeWithText("Installing 2.0.3…").assertDoesNotExist()
        compose.onNodeWithTag("update-claude-code").assertIsNotEnabled()
        androidx.test.espresso.Espresso.pressBack()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("software-sheet").fetchSemanticsNodes().isEmpty() }
        compose.onNode(hasText("Updating…") and hasTestTag("software-device:mac")).assertDoesNotExist()
        reads("rt-mac", "Offline")
        // Back while the CLI is still installing, it says so again.
        online(true)
        compose.runOnIdle { runtimes.refresh() }
        compose.waitUntil(5_000) { runtimes.devices.all { it.online } }
        reads("rt-mac", "Updating…")
    }

    @Test fun aRestartShowsOnThatComputersRowsInsteadOfOffline() {
        rowStates()
        render()
        updateHere("runtime")
        goesOffline()
        reads("rt-mac", "Updating…")
        shot("software-row-restarting.png")
        reads("rt-codex", "Updating…")
        reads("rt-gone", "Deleting")
        reads("rt-other", null)
        online(true)
        update = update.copy(currentVersion = "1.5.0")
        compose.waitUntil(8_000) { software.restarts.isEmpty() }
        compose.waitUntil(5_000) { runtimes.devices.all { it.online } }
        reads("rt-mac", "Signed out")
        reads("rt-codex", "Disabled")
    }

    @Test fun aRestartThatNeverComesBackReadsOfflineAgain() {
        rowStates()
        render()
        updateHere("runtime")
        goesOffline()
        reads("rt-mac", "Updating…")
        ahead = 5 * 60_000L
        compose.waitUntil(8_000) { software.restarts.isEmpty() }
        reads("rt-mac", "Offline")
        reads("rt-codex", "Disabled")
    }

    @Test fun anOfflineComputerWithNothingUpdatingReadsOffline() {
        rowStates()
        online(false)
        render()
        compose.onNodeWithTag("software-device:mac", useUnmergedTree = true).assertIsDisplayed()
        reads("rt-mac", "Offline")
        reads("rt-codex", "Disabled")
        reads("rt-gone", "Deleting")
        reads("rt-other", null)
    }

    /** An Update an offline computer can't take isn't offered; its software still opens. */
    @Test fun anOfflineComputerOffersNoUpdate() {
        val entry = hasTestTag("software-device:mac")
        rowStates()
        render()
        compose.onNode(entry and hasText("Update")).assertIsDisplayed()
        goesOffline()
        list().performScrollToIndex(0)
        shot("software-chip-offline.png")
        compose.onNode(entry and hasText("Update")).assertDoesNotExist()
        compose.onNode(entry and hasContentDescription("Software")).assertIsDisplayed()
        open()
        state("Computer offline")
        androidx.test.espresso.Espresso.pressBack()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("software-sheet").fetchSemanticsNodes().isEmpty() }
        // Back online, it offers it again.
        online(true)
        compose.runOnIdle { runtimes.refresh() }
        compose.waitUntil(5_000) { runtimes.devices.all { it.online } }
        compose.onNode(entry and hasText("Update")).assertIsDisplayed()
    }

    @Test fun aRestartHoldsThatComputersOtherActionsUntilItIsBack() {
        twoBoxes()
        render()
        actions(mac = true)
        updateHere("runtime")
        list().performScrollToIndex(0)
        shot("software-restart-holds-actions.png")
        actions(mac = false)
        update = update.copy(currentVersion = "1.5.0")
        compose.waitUntil(8_000) { software.restarts.isEmpty() }
        compose.waitUntil(5_000) { !runtimes.loading }
        actions(mac = true)
    }

    @Test fun aRestartThatNeverComesBackGivesTheActionsBack() {
        twoBoxes()
        render()
        updateHere("runtime")
        actions(mac = false)
        ahead = 5 * 60_000L
        compose.waitUntil(8_000) { software.restarts.isEmpty() }
        compose.waitUntil(5_000) { !runtimes.loading }
        actions(mac = true)
    }

    @Test fun aCliUpdateLeavesTheComputersOtherActions() {
        onUpdate = { update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(updating = true) else it }) }
        twoBoxes()
        render()
        updateHere("claude-code")
        assertEquals("claude-code", ComputerUpdate.updating(software.updates["mac"])?.id)
        actions(mac = true)
    }

    @Test fun theMetersKeepTheirWidthBesideUpdating() {
        onUpdate = { update = update.copy(agents = update.agents.map { if (it.provider == "claude-code") it.copy(updating = true) else it }) }
        twoBoxes()
        render()
        updateHere("claude-code")
        list().performScrollToIndex(0)
        shot("software-header-meters.png")
        val width = InstrumentationRegistry.getInstrumentation().targetContext.resources.configuration.screenWidthDp
        fun bounds(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, useUnmergedTree = true)[0].fetchSemanticsNode().boundsInRoot
        val meters = listOf("CPU" to "24%", "MEM" to "75%", "DISK" to "42%").map { (label, percent) ->
            val meter = hasContentDescription("$label usage")
            val (name, value) = bounds(hasText(label) and hasAnyAncestor(meter)) to bounds(hasText(percent) and hasAnyAncestor(meter))
            val oneLine = value.left >= name.right && value.top < name.bottom && name.top < value.bottom
            if (width > 320) assertTrue("$label and $percent on one line: $name, $value", oneLine)
            else assertTrue("$label and $percent apart: $name, $value", oneLine || value.top >= name.bottom - 0.5f)
            val whole = bounds(meter)
            listOf(name, value).forEach { assertTrue("$label inside its meter: $it in $whole", it.left >= whole.left - 0.5f && it.right <= whole.right + 0.5f) }
            whole
        }
        meters.zipWithNext { left, right -> assertTrue("meters apart: $left, $right", left.right <= right.left) }
        listOf("CPU", "24%", "MEM", "75%", "DISK", "42%").forEach { text ->
            val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            compose.onAllNodes(hasText(text), useUnmergedTree = true)[0].performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(results) }
            val layout = results.single()
            // Not hasVisualOverflow: this action lays the text out again at the width on offer, so any shorter text reads as overflowing.
            val drawn = layout.getLineRight(0) - layout.getLineLeft(0)
            assertTrue("$text is whole on one line: ${layout.lineCount} lines, $drawn px drawn in ${layout.size}, height overflow ${layout.didOverflowHeight}",
                layout.lineCount == 1 && !layout.isLineEllipsized(0) && !layout.didOverflowHeight && drawn <= layout.size.width + 0.5f)
        }
        val chip = bounds(hasTestTag("software-device:mac"))
        assertTrue("the meters are below the entry: $chip, ${meters[0]}", meters.all { it.top >= chip.bottom - 0.5f })
        // Only the icon column is left of them: 20 dp page, 20 dp card, 28 dp icon, 12 dp gap, then 40 dp on the right.
        val density = InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        assertEquals("meters use the whole column", (width - 120) * density, meters.last().right - meters.first().left, 2 * density)
    }

    @Test fun aNarrowScreenKeepsVersionsWhole() {
        // The sheet is its own window, so only the device's own width narrows it.
        val width = InstrumentationRegistry.getInstrumentation().targetContext.resources.configuration.screenWidthDp
        assumeTrue("Needs a 320 dp wide screen, this one is $width dp", width <= 320)
        render()
        compose.onNodeWithText("Update").assertIsDisplayed()
        open()
        val version = compose.onNodeWithText("2.0.1 → 2.0.3").assertIsDisplayed().fetchSemanticsNode()
        val button = compose.onNodeWithTag("update-claude-code").assertIsDisplayed().fetchSemanticsNode()
        val row = compose.onNodeWithTag("software-claude-code").fetchSemanticsNode()
        assertTrue("version on one line", version.layoutInfo.height < 2 * 24 * version.layoutInfo.density.density)
        assertTrue("button inside its row", button.boundsInRoot.right <= row.boundsInRoot.right + 0.5f)
        assertEquals(0, compose.onAllNodesWithText("2.0.3", substring = true).fetchSemanticsNodes().count { it.boundsInRoot.width <= 0f })
        shot("software-narrow.png")
    }
}
