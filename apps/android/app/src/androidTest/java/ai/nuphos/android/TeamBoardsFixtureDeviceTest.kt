package ai.nuphos.android

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.TeamBoardsApi
import ai.nuphos.android.session.TeamBoardsStore
import ai.nuphos.android.ui.boards.TeamBoardScreen
import ai.nuphos.android.ui.boards.TeamBoardsPage
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import java.io.File
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** The Boards tab and an open Board over made-up answers; `-e darkTheme true` switches to dark appearance. */
class TeamBoardsFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val calls = CopyOnWriteArrayList<String>()
    @Volatile private var boards: () -> String = { """{"boards":[
        {"id":"b1","title":"Q4 Release Readiness","pinnedAt":"2026-12-08T08:00:00Z"},
        {"id":"b2","title":"Sprint 14 Tracker","folderId":"f1"},
        {"id":"b3","title":"On-Call Handoff","folderId":"f2"},
        {"id":"b4","title":"Weekly Metrics"}]}""" }
    @Volatile private var folders: suspend () -> String = { """{"folders":[{"id":"f1","name":"Engineering"},{"id":"f2","name":"Operations"}]}""" }
    @Volatile private var board: () -> String = { """{"id":"b1","title":"Q4 Release Readiness","html":"<h1>Ready</h1>"}""" }

    private val store = TeamBoardsStore(TeamBoardsApi("team-1") { method, path, _ ->
        calls += "$method $path"
        when {
            path == "teams/team-1/boards" -> boards()
            path == "teams/team-1/board-folders" -> folders()
            path.endsWith("/items") -> """{"items":[]}"""
            path.endsWith("/runners") -> """{"runners":[]}"""
            path.endsWith("/pin") -> {
                val id = path.split('/')[3]
                """{"id":"$id","title":"Weekly Metrics"${if (method == "PUT") ""","pinnedAt":"2026-12-16T08:00:00Z"""" else ""}}"""
            }
            else -> board()
        }
    })
    private val opened = CopyOnWriteArrayList<String>()

    private fun offline(): Nothing = throw IOException("offline")
    private fun refused(status: Int, code: String): Nothing = throw AgentChatApi.Conflict.Other(code, code, status)

    private fun render(content: @Composable () -> Unit) = compose.setContent {
        NuphosTheme(darkTheme = dark) { Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) { content() } }
    }

    private fun list(canEdit: Boolean = true, wide: Boolean = false, load: Boolean = true, chrome: PaddingValues = PaddingValues(0.dp)) {
        if (load) compose.runOnUiThread { runBlocking { store.refresh() } }
        render {
            CompositionLocalProvider(LocalNuphosChromeInsets provides chrome) {
                TeamBoardsPage(store, canEdit, wide, selectedId = null, detailEmpty = true, onOpen = { opened += it })
            }
        }
        compose.waitForIdle()
    }

    private fun has(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun waitTag(tag: String) = compose.waitUntil(8_000) { has(tag) }
    private fun top(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.top
    private fun bounds(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    // Home's bars as LocalNuphosChromeInsets reports them: the page runs under both, so its content must start
    // below the top bar and end above the tab bar.
    private val bars = PaddingValues(top = 96.dp, bottom = 84.dp)
    private fun assertBetweenTheBars(what: String, rect: Rect) {
        val root = compose.onRoot().fetchSemanticsNode().boundsInRoot
        val top = with(compose.density) { bars.calculateTopPadding().toPx() }
        val bottom = root.bottom - with(compose.density) { bars.calculateBottomPadding().toPx() }
        assertTrue("$what starts at ${rect.top}px, under the top bar that ends at ${top}px", rect.top >= top - 0.5f)
        assertTrue("$what ends at ${rect.bottom}px, under the tab bar that starts at ${bottom}px", rect.bottom <= bottom + 0.5f)
    }
    private fun actions(tag: String) =
        compose.onNodeWithTag(tag).fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions).orEmpty()

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(400) // The WebView and popups draw outside Compose's own clock.
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        val dir = inst.targetContext.getExternalFilesDir(null)!!.apply { mkdirs() }
        File(dir, "boards-$name-${if (dark) "dark" else "light"}.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    /** The open Board's WebView, found in the resumed activity's views. */
    private fun webView(): WebView = compose.runOnUiThread {
        fun all(view: View): Sequence<View> = sequenceOf(view) +
            ((view as? ViewGroup)?.let { group -> (0 until group.childCount).asSequence().flatMap { all(group.getChildAt(it)) } } ?: emptySequence())
        val root = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).single().window.decorView
        all(root).filterIsInstance<WebView>().single()
    }

    /** What [script] gives in the open Board's page, as JSON. */
    private fun eval(web: WebView, script: String): String {
        val done = CountDownLatch(1)
        var answer = "null"
        compose.runOnUiThread { web.evaluateJavascript(script) { answer = it ?: "null"; done.countDown() } }
        assertTrue("No answer to: $script", done.await(10, TimeUnit.SECONDS))
        return answer
    }

    /** A made-up dashboard: a sticky tab row over a `fr` grid whose tables do not wrap, so each is wider than a phone. */
    private val wideGridBoard = run {
        fun card(id: String, rows: Int) = "<div class='card' id='$id'><h2>Section $id</h2><div class='scroll'><table>" +
            (1..rows).joinToString("") { "<tr><td>Row $it</td><td>${it * 7}</td><td>Example metric label</td><td>2026-12-01 00:00</td></tr>" } +
            "</table></div></div>"
        "<style>body{padding:16px 24px 48px}.tabs{position:sticky;top:0;display:flex;gap:6px;background:#f7f6f3;padding:8px 0}" +
            ".card{border:1px solid #e6e3de;border-radius:12px;padding:16px;margin-bottom:16px}" +
            ".two-col{display:grid;grid-template-columns:1.25fr 1fr;gap:16px}.scroll{overflow-x:auto}td{white-space:nowrap;padding:4px 12px}</style>" +
            "<div class='tabs' id='tabs'><a href='#a'>Overview</a><a href='#b'>Signups</a><a href='#c'>Teams</a></div>" +
            card("a", 20) + "<div class='two-col'>" + card("b", 10) + card("c", 10) + "</div>" + card("d", 40) + card("e", 30)
    }

    @Test fun theListShowsPinnedThenFoldersThenLooseBoardsAndOpensOne() {
        list()
        val order = listOf("boards.pinned.header", "boards.pinned.row.b1", "boards.folder.f1", "boards.row.b2", "boards.folder.f2", "boards.row.b3",
            "boards.row.b1", "boards.row.b4")
        order.forEach { assertTrue(it, has(it)) }
        assertEquals(order, order.sortedBy(::top))
        shot("list")
        compose.onNodeWithTag("boards.row.b4").performClick()
        compose.waitForIdle()
        assertEquals(listOf("b4"), opened.toList())
    }

    @Test fun aFolderFoldsAndSaysSo() {
        list()
        fun state() = compose.onNodeWithTag("boards.folder.f1").fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)
        val expanded = state()
        compose.onNodeWithTag("boards.folder.f1").performClick()
        compose.waitUntil(4_000) { !has("boards.row.b2") }
        assertTrue(state() != expanded)
        compose.onNodeWithTag("boards.folder.f1").performClick()
        waitTag("boards.row.b2")
        assertEquals(expanded, state())
    }

    @Test fun anEditorPinsFromTheMenuAndUnpinsWithTalkBack() {
        list()
        compose.onNodeWithTag("boards.row.b4").performTouchInput { longClick() }
        waitTag("menu.pin")
        shot("menu")
        compose.onNodeWithTag("menu.pin").performClick()
        waitTag("boards.pinned.row.b4")
        val unpin = actions("boards.pinned.row.b4").single()
        assertEquals(inst.targetContext.getString(R.string.pins_unpin), unpin.label)
        compose.runOnIdle { unpin.action() }
        compose.waitUntil(8_000) { !has("boards.pinned.row.b4") }
        assertEquals(listOf("PUT teams/team-1/boards/b4/pin", "DELETE teams/team-1/boards/b4/pin"), calls.filter { !it.startsWith("GET") })
    }

    @Test fun aViewerIsOfferedNoWayToPin() {
        list(canEdit = false)
        assertTrue(actions("boards.row.b4").isEmpty())
        assertNull(compose.onNodeWithTag("boards.row.b4").fetchSemanticsNode().config.getOrNull(SemanticsActions.OnLongClick))
        compose.onNodeWithTag("boards.row.b4").performTouchInput { longClick() }
        compose.waitForIdle()
        assertTrue(!has("menu.pin"))
        compose.onNodeWithTag("boards.pinned.row.b1").performClick()
        compose.waitForIdle()
        assertTrue("b1" in opened)
    }

    private fun sharedBoards() {
        boards = { """{"boards":[
            {"id":"b1","title":"Hiring Plan (can view)","access":"view"},
            {"id":"b2","title":"My Private Notes (can edit)","access":"edit"},
            {"id":"b3","title":"Weekly Metrics (legacy)"}]}""" }
        folders = { """{"folders":[]}""" }
    }

    private fun canPin(id: String) = actions("boards.row.$id").isNotEmpty()

    // The Board's own `access` decides, not the team role (#8023).
    @Test fun anEditorCannotPinABoardSharedAsCanView() {
        sharedBoards()
        list(canEdit = true)
        compose.onNodeWithTag("boards.row.b1").performTouchInput { longClick() }
        compose.waitForIdle()
        shot("access-view-menu")
        assertTrue("A view-only Board offers Pin", !has("menu.pin") && !canPin("b1"))
        assertTrue(canPin("b2"))
        assertTrue(canPin("b3"))
    }

    @Test fun aViewerCanPinABoardWithEditAccessAndNotALegacyOne() {
        sharedBoards()
        list(canEdit = false)
        assertTrue(!canPin("b1"))
        assertTrue(!canPin("b3"))
        compose.onNodeWithTag("boards.row.b2").performTouchInput { longClick() }
        compose.waitForIdle()
        shot("access-edit-menu")
        assertTrue("A Board with edit access offers no Pin", has("menu.pin") && canPin("b2"))
    }

    private fun refreshStartsRunners(access: String, canEdit: Boolean): Boolean {
        board = { """{"id":"b1","title":"Q4 Release Readiness","html":"<h1>Ready</h1>","access":"$access"}""" }
        render { TeamBoardScreen(store, "b1", wide = false, canEdit = canEdit, onBack = {}) }
        waitTag("boards.webview")
        compose.onNodeWithTag("boards.reload").assertIsEnabled().performClick()
        compose.waitUntil(8_000) { calls.count { it == "GET teams/team-1/boards/b1" } == 2 }
        return calls.any { "/runners" in it }
    }

    @Test fun refreshingAViewOnlyBoardStartsNoRunners() = assertTrue(!refreshStartsRunners("view", canEdit = true))

    // Running a script takes a team write role on top of `edit`.
    @Test fun aViewersRefreshOfABoardTheyHoldStartsNoRunners() = assertTrue(!refreshStartsRunners("edit", canEdit = false))

    @Test fun anEditorsRefreshOfABoardWithEditAccessStartsItsRunners() = assertTrue(refreshStartsRunners("edit", canEdit = true))

    @Test fun theFirstAndLastRowsRestBetweenHomesBars() {
        boards = { (0 until 30).joinToString(",", "{\"boards\":[", "]}") { """{"id":"m$it","title":"Board $it"}""" } }
        folders = { """{"folders":[]}""" }
        list(chrome = bars)
        assertBetweenTheBars("The first row", bounds("boards.row.m0"))
        compose.onNodeWithTag("boards.list").performScrollToIndex(29)
        compose.waitForIdle()
        assertBetweenTheBars("The last row", bounds("boards.row.m29"))
    }

    @Test fun theEmptyPageRestsBetweenHomesBars() {
        boards = { """{"boards":[]}""" }
        folders = { """{"folders":[]}""" }
        list(chrome = bars)
        assertBetweenTheBars("The empty page", bounds("boards.empty"))
    }

    @Test fun thePullSpinnerShowsBelowTheTopBar() {
        list(chrome = bars)
        val late = CompletableDeferred<Unit>()
        val filed = folders
        folders = { late.await(); filed() }
        compose.onNodeWithTag("boards.list").performTouchInput { swipeDown() }
        val spinner = hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)
        compose.waitUntil(4_000) { compose.onAllNodes(spinner, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        val rect = compose.onNode(spinner, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        late.complete(Unit)
        val top = with(compose.density) { bars.calculateTopPadding().toPx() }
        assertTrue("The pull spinner starts at ${rect.top}px, under the top bar that ends at ${top}px", rect.top >= top - 0.5f)
    }

    @Test fun anEmptyTeamSaysWhatBoardsAreAndCanBePulled() {
        boards = { """{"boards":[]}""" }
        folders = { """{"folders":[]}""" }
        list()
        compose.onNodeWithTag("boards.empty").assertIsDisplayed()
        shot("empty")
        boards = { """{"boards":[{"id":"b4","title":"Weekly Metrics"}]}""" }
        compose.onNodeWithTag("boards.empty").performTouchInput { swipeDown() }
        waitTag("boards.row.b4")
    }

    @Test fun pullingTheEmptyPageAlsoBringsFoldersThatArriveAfterTheBoards() {
        val (filled, filed) = boards to folders
        boards = { """{"boards":[]}""" }
        folders = { """{"folders":[]}""" }
        list()
        val late = CompletableDeferred<Unit>()
        boards = filled
        folders = { late.await(); filed() }
        compose.onNodeWithTag("boards.empty").performTouchInput { swipeDown() }
        waitTag("boards.list")
        late.complete(Unit)
        compose.waitUntil(8_000) { !store.loading }
        compose.waitForIdle()
        assertTrue("The folders that arrived after the Boards are not shown", has("boards.folder.f1"))
    }

    @Test fun aListThatFailedToLoadCanBeTriedAgain() {
        val answer = boards
        boards = { offline() }
        list()
        compose.onNodeWithTag("boards.error").assertIsDisplayed()
        shot("error")
        boards = answer
        compose.onNodeWithTag("boards.retry").performClick()
        waitTag("boards.list")
    }

    @Test fun foldersThatFailedToLoadSaySoAboveTheBoards() {
        val answer = folders
        folders = { refused(500, "internal") }
        list()
        compose.onNodeWithText(inst.targetContext.getString(R.string.boards_folders_failed)).assertIsDisplayed()
        assertTrue(has("boards.row.b2"))
        folders = answer
        compose.onNodeWithTag("boards.folders.retry").performClick()
        waitTag("boards.folder.f1")
    }

    @Test fun aWideScreenOpensTheFirstBoardOnce() {
        list(wide = true)
        compose.waitUntil(4_000) { opened.isNotEmpty() }
        assertEquals(listOf("b1"), opened.toList())
    }

    @Test fun aBoardOpensReloadsAndGoesBack() {
        var back = 0
        render { TeamBoardScreen(store, "b1", wide = false, canEdit = false, onBack = { back++ }) }
        waitTag("boards.webview")
        compose.onNodeWithText("Q4 Release Readiness").assertIsDisplayed()
        compose.waitUntil(8_000) { calls.count { it.endsWith("/items") } == 1 }
        shot("board")
        compose.onNodeWithTag("boards.reload").assertIsEnabled().performClick()
        compose.waitUntil(8_000) { calls.count { it == "GET teams/team-1/boards/b1" } == 2 }
        compose.onNodeWithContentDescription(inst.targetContext.getString(R.string.chats_back)).performClick()
        compose.runOnIdle { assertEquals(1, back) }
    }

    /** Opens a Board that shows [html] and waits until the element [id] is in its page. */
    private fun openPage(html: String, id: String): WebView {
        board = { JSONObject().put("id", "b1").put("title", "Q4 Release Readiness").put("html", html).toString() }
        render { TeamBoardScreen(store, "b1", wide = false, canEdit = false, onBack = {}) }
        waitTag("boards.webview")
        val web = webView()
        compose.waitUntil(15_000) { eval(web, "document.getElementById('$id')!==null&&document.readyState==='complete'") == "true" }
        return web
    }

    private fun assertTheTabRowStaysAtTheTop(html: String, shotName: String) {
        val web = openPage(html, "tabs")
        fun number(script: String) = eval(web, script).toDouble()
        fun state() = eval(web, "JSON.stringify({innerWidth:innerWidth,visualWidth:visualViewport.width,scrollY:scrollY,visualTop:visualViewport.offsetTop})")
        // pageDown does nothing until the WebView has measured the page, and a second call restarts the scroll, so wait and ask once.
        compose.waitUntil(8_000) { compose.runOnUiThread { web.canScrollVertically(1) } }
        compose.runOnUiThread { web.pageDown(true) }
        compose.waitUntil(8_000) { number("scrollY+visualViewport.offsetTop") > 1_000 }
        Thread.sleep(500)
        assertEquals("The tab row stays at the top of the screen (${state()})", 0.0,
            number("document.getElementById('tabs').getBoundingClientRect().top-visualViewport.offsetTop"), 1.0)
        assertEquals("The page is laid out as wide as the screen (${state()})", number("visualViewport.width"), number("innerWidth"), 1.0)
        val side = "(function(){scrollBy(120,0);var x=scrollX;scrollBy(-120,0);return x})()"
        assertTrue("The part of the page past the screen's right edge can be scrolled to (${state()})", number(side) > 0)
        shot(shotName)
    }

    @Test fun theTabRowStaysAtTheTopOfABoardWhoseGridIsWiderThanThePhone() =
        assertTheTabRowStaysAtTheTop(wideGridBoard, "board-sticky-grid")

    @Test fun theTabRowStaysAtTheTopOfAWideBoardThatBringsItsOwnViewport() = assertTheTabRowStaysAtTheTop(
        "<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"></head><body>$wideGridBoard</body></html>",
        "board-sticky-own-viewport")

    @Test fun aSmallTableBesideTextKeepsItsWidthAndDoesNotCoverTheText() {
        val rows = (1..4).joinToString("") { "<tr><td>Pro</td><td>12</td><td>80</td></tr>" }
        val web = openPage("<style>body{padding:16px}.row{display:flex;gap:16px}p{margin:0}td{white-space:nowrap;padding:4px 12px;border:1px solid #bbb}</style>" +
            "<div class='row'><div><table id='table' style='border-collapse:collapse'>$rows</table></div>" +
            "<p id='text'>This paragraph sits beside the table and explains what the numbers mean.</p></div>", "table")
        fun edge(id: String, side: String) = eval(web, "document.getElementById('$id').getBoundingClientRect().$side").toDouble()
        shot("board-small-table")
        val table = edge("table", "right")
        val text = edge("text", "left")
        assertTrue("The table ends at ${table}px, over the text that starts at ${text}px", table <= text)
    }

    @Test fun aBoardThatCannotBeReadOffersARetryAndADeletedOneDoesNot() {
        val answer = board
        board = { offline() }
        render { TeamBoardScreen(store, "b1", wide = false, canEdit = true, onBack = {}) }
        waitTag("boards.detail.error")
        shot("board-error")
        board = answer
        compose.onNodeWithTag("boards.detail.retry").performClick()
        waitTag("boards.webview")
        // "Try again" only reads, also for an editor.
        assertTrue(calls.none { "/runners" in it })
        board = { refused(404, "board_not_found") }
        compose.onNodeWithTag("boards.reload").performClick()
        waitTag("boards.detail.error")
        compose.onNodeWithText(inst.targetContext.getString(R.string.boards_deleted)).assertIsDisplayed()
        assertTrue(!has("boards.detail.retry"))
    }

    @Test fun tappingTheTitleScrollsALongBoardBackToItsTop() {
        val sections = (1..60).joinToString("") { "<p style='margin:0;padding:24px 16px'>Section $it</p>" }
        board = { """{"id":"b1","title":"Q4 Release Readiness","html":"<h1>Ready</h1>$sections"}""" }
        render { TeamBoardScreen(store, "b1", wide = false, canEdit = false, onBack = {}) }
        waitTag("boards.webview")
        val web = webView()
        fun state() = compose.runOnUiThread {
            "scrollY=${web.scrollY} height=${web.height} contentHeight=${web.contentHeight} canScrollDown=${web.canScrollVertically(1)}"
        }
        // Ask once, when the page is laid out taller than the view: each pageDown restarts the smooth scroll, so
        // asking again before it has moved can hold the page at its top.
        runCatching { compose.waitUntil(15_000) { compose.runOnUiThread { web.canScrollVertically(1) } } }
        compose.runOnUiThread { web.pageDown(true) }
        runCatching { compose.waitUntil(15_000) { compose.runOnUiThread { web.scrollY > web.height } } }
        assertTrue("The Board scrolled well away from its top (${state()})", compose.runOnUiThread { web.scrollY > web.height })
        val bottom = compose.runOnUiThread { web.scrollY }
        val title = compose.onNodeWithText("Q4 Release Readiness")
        assertEquals("What a screen reader says a tap on the title does", "Scroll back to the top",
            title.fetchSemanticsNode().config.getOrNull(SemanticsActions.OnClick)?.label)
        title.performClick()
        runCatching { compose.waitUntil(5_000) { compose.runOnUiThread { web.scrollY == 0 } } }
        assertEquals("The Board is back at its top after its title is tapped (it was at ${bottom}px; ${state()})", 0, compose.runOnUiThread { web.scrollY })
        shot("board-top")
    }
}
