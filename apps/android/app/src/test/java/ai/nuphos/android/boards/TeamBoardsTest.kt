package ai.nuphos.android.boards

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.TeamBoardsApi
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamBoardFolder
import ai.nuphos.android.model.TeamBoardOrder
import ai.nuphos.android.model.TeamBoardSummary
import ai.nuphos.android.model.compareNatural
import ai.nuphos.android.session.TeamBoardHost
import ai.nuphos.android.session.TeamBoardSandbox
import ai.nuphos.android.session.TeamBoardsStore
import ai.nuphos.android.ui.boards.TeamBoardDetail
import ai.nuphos.android.ui.boards.firstBoard
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Boards rules shared with iOS (`TeamBoardsTests.swift`), and what Android adds around them. */
class TeamBoardsTest {
    private class Backend {
        val calls = mutableListOf<Triple<String, String, String?>>()
        private val answers = mutableMapOf<String, () -> String>()
        val api = TeamBoardsApi("team-1") { method, path, body ->
            calls += Triple(method, path, body?.compact)
            (answers["$method $path"] ?: error("Unexpected $method $path"))()
        }

        fun on(route: String, body: () -> String) { answers[route] = body }

        fun serving(boards: String = """{"id":"b1","title":"One"}""", folders: String = """{"id":"f1","name":"F"}""") = apply {
            on("GET teams/team-1/boards") { """{"boards":[$boards]}""" }
            on("GET teams/team-1/board-folders") { """{"folders":[$folders]}""" }
        }
    }

    private fun refused(status: Int, code: String): Nothing = throw AgentChatApi.Conflict.Other(code, code, status)

    private fun summary(id: String, title: String = id, folder: String? = null, position: Double? = null, pinned: String? = null) =
        TeamBoardSummary(id, title, folder, position, pinned)

    private fun document(page: String) =
        TeamBoardSandbox.document(page, "board-1", "nonce-123", dark = true, vars = mapOf("--nuphos-text" to "#fff"))

    @Test fun pinnedBoardsSortByWhenTheyWerePinned() {
        val boards = listOf(
            summary("b3", "Release Tracker", pinned = "2026-12-10T12:00:00Z"),
            summary("b1", "Incident Status", pinned = "2026-12-08T08:00:00Z"),
            summary("b2", "Unpinned Board"),
            summary("b4", "Sprint 2", pinned = "2026-12-08T08:00:00Z"),
        )
        assertEquals(listOf("b1", "b4", "b3"), TeamBoardOrder.pinned(boards).map { it.id })
    }

    @Test fun sharedOrderPlacesPositionsBeforeUnplacedAndFoldersBeforeBoards() {
        val folders = listOf(TeamBoardFolder("f2", "Operations"), TeamBoardFolder("f1", "Engineering", 2048.0))
        val boards = listOf(
            summary("b-pos", "Zeta", position = 1024.0),
            summary("b-unplaced-10", "Sprint 10"),
            summary("b-unplaced-2", "Sprint 2"),
            summary("b-orphan", "Orphaned", folder = "missing-folder"),
            summary("b-in-eng-2", "Roadmap", folder = "f1", position = 200.0),
            summary("b-in-eng-1", "Alerts", folder = "f1", position = 100.0),
        )
        val entries = TeamBoardOrder.topLevel(boards, folders)
        assertEquals(listOf("b-pos", "f1", "f2", "b-orphan", "b-unplaced-2", "b-unplaced-10"), entries.map {
            when (it) {
                is TeamBoardOrder.Entry.Folder -> it.folder.id
                is TeamBoardOrder.Entry.Board -> it.board.id
            }
        })
        assertEquals(listOf("b-in-eng-1", "b-in-eng-2"), (entries[1] as TeamBoardOrder.Entry.Folder).boards.map { it.id })
    }

    @Test fun theFirstBoardMayBeInsideAFolder() {
        val folders = listOf(TeamBoardFolder("empty", "A", 1.0), TeamBoardFolder("f", "B", 2.0))
        val entries = TeamBoardOrder.topLevel(listOf(summary("loose"), summary("filed", folder = "f")), folders)
        assertEquals("filed", firstBoard(entries)?.id)
        assertNull(firstBoard(emptyList()))
    }

    @Test fun namesCompareDigitsAsNumbers() {
        assertTrue(compareNatural("Sprint 9", "Sprint 14") < 0)
        assertTrue(compareNatural("Sprint", "Sprint 1") < 0)
        assertTrue(compareNatural("2 Weeks", "Alerts") < 0)
        assertEquals(0, compareNatural("Sprint 2", "Sprint 2"))
    }

    @Test fun onlyEditorsAndAdministratorsMayChangePins() {
        assertTrue(Team(id = "t", name = "T", role = "EDITOR").canEdit)
        assertTrue(Team(id = "t", name = "T", role = "ADMINISTRATOR").canEdit)
        assertTrue(Team(id = "t", name = "T", isOwner = true).canEdit)
        assertFalse(Team(id = "t", name = "T", role = "VIEWER").canEdit)
        assertFalse(Team(id = "t", name = "T").canEdit)
    }

    @Test fun documentPutsThePolicyFirstAndStripsResourceHints() {
        for (page in listOf(
            "<p>MARK</p>",
            "<!doctype html><p>MARK</p>",
            "<html><head><title>t</title></head><body>MARK</body></html>",
            "<link rel=\"preconnect\" href=\"https://evil.example\"><link rel='dns-prefetch' href='//evil.example'><p>MARK</p>",
            "<div><template shadowrootmode=\"open\"></template></div><p>MARK</p>",
        )) {
            val doc = document(page)
            assertTrue(page, doc.startsWith("<!doctype html><html><head>"))
            for (rule in listOf("default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'"))
                assertTrue("$rule: $page", doc.contains(rule))
            assertFalse(page, doc.contains("cdn.jsdelivr.net"))
            assertFalse(page, doc.contains("evil.example"))
            assertFalse(page, doc.contains(" shadowrootmode="))
            assertTrue(page, doc.indexOf("Content-Security-Policy") < doc.indexOf("MARK"))
            assertTrue(page, doc.indexOf("window.nuphos.board=board") < doc.indexOf("MARK"))
        }
        val own = document("<meta name=\"viewport\" content=\"width=device-width\"><p>x</p>")
        assertEquals(1, Regex("name=\"viewport\"").findAll(own).count())
    }

    @Test fun documentHoldsThePageScaleUnlessThePageIsDrawnWiderOrZoomedOut() {
        fun viewports(page: String) = Regex("<meta\\b[^>]*\\bviewport\\b[^>]*>", RegexOption.IGNORE_CASE).findAll(document(page)).map { it.value }.toList()
        assertEquals(listOf("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,minimum-scale=1,viewport-fit=cover\">"), viewports("<p>x</p>"))
        for ((page, held) in listOf(
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" to
                "<meta name=\"viewport\" content=\"minimum-scale=1,width=device-width, initial-scale=1\">",
            "<meta content='width=device-width' name='viewport'>" to "<meta content='minimum-scale=1,width=device-width' name='viewport'>",
            "<META NAME=viewport CONTENT=width=device-width>" to "<META NAME=viewport CONTENT=minimum-scale=1,width=device-width>",
        )) assertEquals(listOf(held), viewports("$page<p>x</p>"))
        for (content in listOf(
            "width=1024",
            "width=1024,initial-scale=0.4",
            "width=device-width,initial-scale=0.5",
            "width=device-width,initial-scale=1,minimum-scale=0.5",
            "width=device-width,minimum-scale=.25",
        )) {
            val own = "<meta name=\"viewport\" content=\"$content\">"
            assertEquals(listOf(own), viewports("$own<p>x</p>"))
        }
    }

    @Test fun responsePolicyIsThePagesOwnWithASandbox() {
        val header = TeamBoardSandbox.RESPONSE_HEADERS.getValue("Content-Security-Policy")
        assertTrue(header.startsWith(TeamBoardSandbox.CSP))
        assertTrue(header.endsWith("; sandbox allow-scripts"))
        assertEquals("()", TeamBoardSandbox.RESPONSE_HEADERS["Connection-Allowlist"])
    }

    @Test fun requestsNeedThisLoadsNonceAKnownOpAndAWholeId() {
        fun parse(raw: String?) = TeamBoardSandbox.parseRequest(raw, "n1")
        assertEquals(TeamBoardSandbox.Request(3, TeamBoardSandbox.Op.List, emptyList()),
            parse("""{"nonce":"n1","id":3,"op":"list","args":[]}"""))
        for (bad in listOf(
            """{"nonce":"wrong","id":3,"op":"list","args":[]}""",
            """{"id":3,"op":"list","args":[]}""",
            """{"nonce":"n1","id":true,"op":"list","args":[]}""",
            """{"nonce":"n1","id":0,"op":"list","args":[]}""",
            """{"nonce":"n1","id":1.5,"op":"list","args":[]}""",
            """{"nonce":"n1","id":1,"op":"exec","args":[]}""",
            "[]", "not json", "", null,
        )) assertNull(bad, parse(bad))
    }

    @Test fun dispatchedJsonHasNoRawLineSeparators() {
        val script = TeamBoardSandbox.dispatchScript("n1", JsonValue.Str("a b c"))
        assertFalse(script.contains(' '))
        assertFalse(script.contains(' '))
    }

    @Test fun hostChecksInputsAndLimitsWrites() = runTest {
        val backend = Backend()
        backend.on("GET teams/team-1/boards/b1/items") { """{"items":[{"id":"i1","version":1,"data":{"title":"Ship"}}]}""" }
        backend.on("POST teams/team-1/boards/b1/items") { """{"id":"i2","version":1,"data":{}}""" }
        var now = 1_000_000L
        val host = TeamBoardHost("b1", backend.api) { now }
        suspend fun ask(op: TeamBoardSandbox.Op, vararg args: JsonValue) = host.handle(TeamBoardSandbox.Request(1, op, args.toList()))
        fun code(reply: JsonValue) = reply["error"]?.get("code")?.stringValue
        val empty = JsonValue.obj()

        assertEquals(1, ask(TeamBoardSandbox.Op.List)["value"]?.arrayValue?.size)
        assertEquals("i1", ask(TeamBoardSandbox.Op.Get, JsonValue.Str("i1"))["value"]?.get("id")?.stringValue)
        assertEquals("not_found", code(ask(TeamBoardSandbox.Op.Get, JsonValue.Str("nope"))))
        assertEquals("invalid_request", code(ask(TeamBoardSandbox.Op.Create, JsonValue.Str("not-an-object"))))
        for (version in listOf(0.0, 1.5, -1.0))
            assertEquals("invalid_request", code(ask(TeamBoardSandbox.Op.Update, JsonValue.Str("i1"), JsonValue.Number(version), empty)))
        assertTrue(backend.calls.none { it.first != "GET" })

        repeat(TeamBoardSandbox.WRITES_PER_MINUTE) {
            assertEquals(JsonValue.Bool(true), ask(TeamBoardSandbox.Op.Create, empty)["ok"])
        }
        assertEquals("rate_limited", code(ask(TeamBoardSandbox.Op.Create, empty)))
        assertEquals(TeamBoardSandbox.WRITES_PER_MINUTE, backend.calls.count { it.first == "POST" })
        now += 61_000
        assertEquals(JsonValue.Bool(true), ask(TeamBoardSandbox.Op.Create, empty)["ok"])
    }

    @Test fun aRequestCannotNameAnotherBoardOrTeam() = runTest {
        val backend = Backend()
        backend.on("GET teams/team-1/boards/b1/items") { """{"items":[]}""" }
        backend.on("POST teams/team-1/boards/b1/items") { """{"id":"i2","version":1,"data":{}}""" }
        val host = TeamBoardHost("b1", backend.api)
        for ((op, args) in listOf("list" to """["b2"]""", "create" to """[{"title":"New"},"b2","team-2"]""")) {
            val raw = """{"nonce":"n1","id":1,"op":"$op","args":$args,"boardId":"b2","teamId":"team-2","path":"teams/team-2/boards/b2/items"}"""
            assertEquals(JsonValue.Bool(true), host.handle(TeamBoardSandbox.parseRequest(raw, "n1")!!)["ok"])
        }
        assertEquals(listOf("GET", "POST").map { it to "teams/team-1/boards/b1/items" }, backend.calls.map { it.first to it.second })
        assertEquals("""{"data":{"title":"New"}}""", backend.calls[1].third)
    }

    @Test fun failuresReachThePageWithTheServersCode() = runTest {
        val backend = Backend()
        val host = TeamBoardHost("b1", backend.api)
        val update = TeamBoardSandbox.Request(7, TeamBoardSandbox.Op.Update, listOf(JsonValue.Str("i1"), JsonValue.Number(1.0), JsonValue.obj()))
        for ((status, code) in listOf(409 to "version_conflict", 403 to "forbidden", 404 to "not_found")) {
            backend.on("PATCH teams/team-1/boards/b1/items/i1") { refused(status, code) }
            val reply = host.handle(update)
            assertEquals(7.0, reply["id"]?.numberValue)
            assertEquals(JsonValue.Bool(false), reply["ok"])
            assertEquals(code, reply["error"]?.get("code")?.stringValue)
        }
        backend.on("PATCH teams/team-1/boards/b1/items/i1") { throw java.io.IOException("No connection") }
        val reply = host.handle(update)
        assertEquals("error", reply["error"]?.get("code")?.stringValue)
        assertEquals("No connection", reply["error"]?.get("message")?.stringValue)
    }

    @Test fun rejectsMalformedItemIds() = runTest {
        val backend = Backend()
        val host = TeamBoardHost("b1", backend.api)
        for (id in listOf("", ".", "..", "../", "../../b2", "a/b", "a\\b", "%2F", "a%2Fb", "%2e%2e", "?", "i1?x=1", "i1#x", "i 1", "x".repeat(129))) {
            for (op in listOf(TeamBoardSandbox.Op.Get, TeamBoardSandbox.Op.Update, TeamBoardSandbox.Op.Remove)) {
                val reply = host.handle(TeamBoardSandbox.Request(1, op, listOf(JsonValue.Str(id), JsonValue.Number(1.0), JsonValue.obj())))
                assertEquals(id, "invalid_request", reply["error"]?.get("code")?.stringValue)
            }
        }
        assertTrue(backend.calls.isEmpty())
        assertTrue(TeamBoardsApi.isItemId("3f2504e0-4f89-41d3-9a0c-0305e82c3301"))
    }

    @Test fun apiNamesItsRoutesAndSendsWholeVersions() = runTest {
        val backend = Backend()
        backend.on("PATCH teams/team-1/boards/b1/items/i1") { """{"id":"i1","version":8,"data":{}}""" }
        backend.on("DELETE teams/team-1/boards/b1/items/i1") { "" }
        backend.on("PUT teams/team-1/boards/b1/pin") { """{"id":"b1","title":"B","pinnedAt":"2026-12-08T08:00:00Z"}""" }
        backend.on("DELETE teams/team-1/boards/b1/pin") { """{"id":"b1","title":"B"}""" }
        assertEquals(8, backend.api.updateItem("b1", "i1", 7, JsonValue.obj()).version)
        backend.api.deleteItem("b1", "i1", 7)
        assertTrue(backend.api.setPinned("b1", true).isPinned)
        assertFalse(backend.api.setPinned("b1", false).isPinned)
        assertEquals("""{"version":7,"data":{}}""", backend.calls[0].third)
        assertEquals("""{"version":7}""", backend.calls[1].third)
    }

    @Test fun aBackendWithoutFoldersHasNone() = runTest {
        val backend = Backend()
        backend.on("GET teams/team-1/board-folders") { refused(404, "route_not_found") }
        assertEquals(emptyList<TeamBoardFolder>(), backend.api.folders())
        backend.on("GET teams/team-1/board-folders") { refused(500, "internal") }
        assertTrue(runCatching { backend.api.folders() }.isFailure)
    }

    @Test fun aFailedFirstReadCanBeRetriedAndALaterOneKeepsTheList() = runTest {
        val backend = Backend().serving()
        val store = TeamBoardsStore(backend.api)
        backend.on("GET teams/team-1/boards") { throw IOException("offline") }
        store.refresh()
        assertTrue(store.failed)
        assertFalse(store.loaded)
        backend.serving()
        store.refresh()
        assertFalse(store.failed)
        assertEquals(listOf("b1"), store.boards.map { it.id })
        backend.on("GET teams/team-1/boards") { throw IOException("offline") }
        store.refresh()
        assertFalse(store.failed)
        assertEquals(listOf("b1"), store.boards.map { it.id })
    }

    @Test fun losingAccessClearsTheList() = runTest {
        val backend = Backend().serving()
        val store = TeamBoardsStore(backend.api).apply { refresh() }
        backend.on("GET teams/team-1/boards") { refused(403, "forbidden") }
        store.refresh()
        assertTrue(store.failed)
        assertTrue(store.boards.isEmpty() && store.folders.isEmpty())
        assertFalse(store.foldersFailed)
    }

    @Test fun foldersThatFailToLoadLeaveTheBoardsReadable() = runTest {
        val backend = Backend().serving(boards = """{"id":"b1","title":"One","folderId":"f1"}""")
        backend.on("GET teams/team-1/board-folders") { refused(500, "internal") }
        val store = TeamBoardsStore(backend.api).apply { refresh() }
        assertTrue(store.foldersFailed)
        assertFalse(store.failed)
        assertEquals("b1", firstBoard(store.entries)?.id)
    }

    @Test fun pinningUsesTheServersAnswerAndAFailureChangesNothing() = runTest {
        val backend = Backend().serving()
        val store = TeamBoardsStore(backend.api).apply { refresh() }
        backend.on("PUT teams/team-1/boards/b1/pin") { refused(403, "forbidden") }
        store.togglePin(store.boards.single())
        assertTrue(store.pinned.isEmpty())
        backend.on("PUT teams/team-1/boards/b1/pin") { """{"id":"b1","title":"One","pinnedAt":"2026-12-08T08:00:00Z"}""" }
        store.togglePin(store.boards.single())
        assertEquals(listOf("b1"), store.pinned.map { it.id })
    }

    @Test fun anOpenBoardSurvivesAFailedReloadButNotALostOne() = runTest {
        val backend = Backend()
        backend.on("GET teams/team-1/boards/b1") { """{"id":"b1","title":"One","html":"<p>1</p>"}""" }
        backend.on("GET teams/team-1/boards/b1/items") { """{"items":[{"id":"i1","version":1,"data":{}}]}""" }
        val detail = TeamBoardDetail(backend.api, "b1")
        detail.reload(restart = false)
        assertEquals("<p>1</p>", (detail.state as TeamBoardDetail.State.Open).board.html)
        assertEquals(0, detail.reloads)
        assertEquals(1, detail.items?.size)
        detail.reload(restart = true)
        assertEquals(1, detail.reloads)

        backend.on("GET teams/team-1/boards/b1") { throw IOException("offline") }
        detail.reload(restart = true)
        assertTrue(detail.state is TeamBoardDetail.State.Open)
        backend.on("GET teams/team-1/boards/b1") { refused(403, "forbidden") }
        detail.reload(restart = true)
        assertEquals(TeamBoardDetail.State.Failed, detail.state)
        backend.on("GET teams/team-1/boards/b1") { refused(404, "board_not_found") }
        detail.reload(restart = true)
        assertEquals(TeamBoardDetail.State.Deleted, detail.state)
    }

    private fun openBoard() = Backend().apply {
        on("GET teams/team-1/boards/b1") { """{"id":"b1","title":"One","html":"<p>1</p>"}""" }
        on("GET teams/team-1/boards/b1/items") { """{"items":[]}""" }
    }

    @Test fun anEditorsRefreshRunsTheIdleRunnersThenReadsWhatTheyWrote() = runTest {
        val backend = openBoard()
        var lists = 0
        backend.on("GET teams/team-1/boards/b1/runners") {
            // Running for two reads after the start, then idle again.
            val running = lists++ in 1..2
            """{"runners":[{"id":"r1","running":$running},{"id":"r2","running":${lists == 1}}]}"""
        }
        backend.on("POST teams/team-1/boards/b1/runners/r1/run") { """{"started":true}""" }
        val detail = TeamBoardDetail(backend.api, "b1")
        var failed = false
        detail.refresh(canEdit = true) { failed = true }
        // The button is free again while the runs go on.
        assertFalse(detail.starting)
        assertTrue(detail.following)
        detail.follow()
        val calls = backend.calls.map { "${it.first} ${it.second.removePrefix("teams/team-1/boards/b1")}" }
        assertEquals(listOf("POST /runners/r1/run"), calls.filter { it.startsWith("POST") })
        assertEquals(4, lists)
        // Read at once, and after each look at the runners.
        assertEquals(4, calls.count { it == "GET /items" })
        assertEquals(listOf("GET /runners", "GET /items"), calls.takeLast(2))
        assertFalse(failed)
        assertFalse(detail.following)
    }

    @Test fun aRunnerThatCannotStartDoesNotStopTheOthersOrTheirResults() = runTest {
        val backend = openBoard()
        var lists = 0
        backend.on("GET teams/team-1/boards/b1/runners") {
            // One failed look on the way is not the end of the runs.
            when (lists++) {
                1 -> refused(500, "internal_error")
                else -> """{"runners":[{"id":"r1","running":false},{"id":"r2","running":${lists == 3}}]}"""
            }
        }
        backend.on("POST teams/team-1/boards/b1/runners/r1/run") { refused(500, "internal_error") }
        backend.on("POST teams/team-1/boards/b1/runners/r2/run") { """{"started":true}""" }
        val detail = TeamBoardDetail(backend.api, "b1")
        var failures = 0
        detail.refresh(canEdit = true) { failures += 1 }
        detail.follow()
        assertEquals(1, failures)
        assertEquals(2, backend.calls.count { it.first == "POST" })
        assertEquals(4, lists)
    }

    @Test fun followingGivesUpWhenTheRunnersCannotBeRead() = runTest {
        val backend = openBoard()
        backend.on("GET teams/team-1/boards/b1/runners") { refused(500, "internal_error") }
        val detail = TeamBoardDetail(backend.api, "b1")
        detail.refresh(canEdit = true) {}
        detail.follow()
        assertEquals(6, backend.calls.count { it.second.endsWith("/runners") })
        assertFalse(detail.following)
    }

    @Test fun aBackendWithoutRunnersIsNotAFailedRefresh() = runTest {
        val backend = openBoard()
        backend.on("GET teams/team-1/boards/b1/runners") { refused(404, "route_not_found") }
        val detail = TeamBoardDetail(backend.api, "b1")
        detail.refresh(canEdit = true) { error("no runners is not a failure") }
        detail.follow()
        assertFalse(detail.following)
    }

    @Test fun aViewersRefreshOnlyReloads() = runTest {
        val backend = openBoard()
        TeamBoardDetail(backend.api, "b1").refresh(canEdit = false) { error("nothing to fail") }
        assertEquals(setOf("GET teams/team-1/boards/b1", "GET teams/team-1/boards/b1/items"), backend.calls.map { "${it.first} ${it.second}" }.toSet())
    }

    @Test fun aRunnerThatCannotStartIsReportedButOneAlreadyRunningIsNot() = runTest {
        val backend = openBoard()
        backend.on("GET teams/team-1/boards/b1/runners") { """{"runners":[{"id":"r1","running":false}]}""" }
        val detail = TeamBoardDetail(backend.api, "b1")
        var failures = 0
        backend.on("POST teams/team-1/boards/b1/runners/r1/run") { refused(409, "board_runner_running") }
        detail.refresh(canEdit = true) { failures += 1 }
        assertEquals(0, failures)
        backend.on("POST teams/team-1/boards/b1/runners/r1/run") { refused(500, "internal_error") }
        detail.refresh(canEdit = true) { failures += 1 }
        assertEquals(1, failures)
        assertTrue(detail.state is TeamBoardDetail.State.Open)
    }
}
