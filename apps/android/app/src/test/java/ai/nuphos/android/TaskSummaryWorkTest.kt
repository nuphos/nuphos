package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.session.LiveToolOutput
import ai.nuphos.android.ui.chat.TaskSummaryWork
import ai.nuphos.android.ui.chat.taskSummaryBackground
import ai.nuphos.android.ui.chat.pollTaskSummary
import ai.nuphos.android.ui.chat.refreshTaskSummary
import ai.nuphos.android.ui.chat.taskSummaryCanArchive
import ai.nuphos.android.ui.chat.taskSummaryIsEmpty
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskSummaryWorkTest {
    @Test fun listsRunningTerminalsAndUnfinishedAsyncTasksOnce() {
        val snapshot = JsonValue.parse("""
            {
              "tools": [
                {"id":"terminal","terminal":{"status":"running","command":"gradle check","output":"Checking"}},
                {"id":"ended","terminal":{"status":"completed","command":"old command"}}
              ],
              "asyncTasks": {
                "same":{"toolCallId":"terminal","state":"running"},
                "worker":{"id":"worker","name":"Read the logs","state":"running"},
                "finished":{"name":"Finished work","state":"completed"}
              }
            }
        """.trimIndent())

        assertEquals(
            listOf(TaskSummaryWork("terminal", "gradle check", "Checking"), TaskSummaryWork("worker", "Read the logs")),
            taskSummaryBackground(snapshot),
        )
    }
    @Test fun longTerminalOutputKeepsTheTailAndMarksItTruncated() {
        fun work(output: String) = taskSummaryBackground(JsonValue.obj(
            "tools" to JsonValue.Arr(listOf(JsonValue.obj(
                "id" to JsonValue.Str("terminal"),
                "terminal" to JsonValue.obj(
                    "status" to JsonValue.Str("running"),
                    "output" to JsonValue.Str(output),
                ),
            ))),
        )).single()

        val tail = "x".repeat(5_999)
        assertEquals(TaskSummaryWork("terminal", null, tail), work(tail))
        assertEquals(TaskSummaryWork("terminal", null, tail, outputTruncated = true), work("prefix😀" + tail))
    }

    @Test fun liveOutputComesBeforeTheStoredOutputAndIsCutTheSameWay() {
        val snapshot = JsonValue.parse("""
            {"tools":[
              {"id":"live","terminal":{"status":"running","output":"Stored"}},
              {"id":"quiet","terminal":{"status":"running","output":"Stored"}}
            ]}
        """.trimIndent())
        fun shown(printed: String) = taskSummaryBackground(snapshot, LiveToolOutput(mapOf("live" to LiveToolOutput.Streams(stdout = printed))))
        val quiet = TaskSummaryWork("quiet", null, "Stored")

        assertEquals(listOf(TaskSummaryWork("live", null, "Printed"), quiet), shown("Printed"))
        val tail = "x".repeat(6_000)
        assertEquals(listOf(TaskSummaryWork("live", null, tail, outputTruncated = true), quiet), shown("prefix" + tail))
    }

    @Test fun revokingConsentDuringAReadStopsTheRemainingRequests() = runTest {
        var consent = true
        val requests = mutableListOf<String>()
        launch {
            pollTaskSummary({ consent },
                { requests += "questions"; delay(100) },
                { requests += "resources" },
                { requests += "downloads" },
                { requests += "triggers" },
            )
        }
        delay(50)
        consent = false
        delay(40_000)
        assertEquals(listOf("questions"), requests)
    }

    @Test fun switchingTeamsBetweenPollsPreventsTheNextPoll() = runTest {
        var selectedTeam = "A"
        val requests = mutableListOf<String>()
        launch {
            pollTaskSummary({ selectedTeam == "A" },
                { requests += "questions" },
                { requests += "resources" },
                { requests += "downloads" },
                { requests += "triggers" },
            )
        }
        delay(100)
        selectedTeam = "B"
        delay(40_000)
        assertEquals(listOf("questions", "resources", "downloads", "triggers"), requests)
    }

    @Test fun aPullReadsEverythingOnceInOrder() = runTest {
        val requests = mutableListOf<String>()
        val finished = refreshTaskSummary({ true },
            { requests += "questions" },
            { requests += "resources" },
            { requests += "downloads" },
            { requests += "triggers" },
        )
        assertTrue(finished)
        assertEquals(listOf("questions", "resources", "downloads", "triggers"), requests)
    }

    @Test fun aPullStopsReadingWhenAccessGoes() = runTest {
        var allowed = true
        val requests = mutableListOf<String>()
        val finished = refreshTaskSummary({ allowed },
            { requests += "questions"; allowed = false },
            { requests += "resources" },
        )
        assertFalse(finished)
        assertEquals(listOf("questions"), requests)
        assertFalse(refreshTaskSummary({ false }, { requests += "questions" }))
        assertEquals(listOf("questions"), requests)
    }

    @Test fun nothingHereYetShowsOnlyOnceATaskHasAnsweredEmpty() {
        val none = emptyList<String>()
        assertTrue(taskSummaryIsEmpty(false, true, none, false, none, none, none, none, none))
        // A Bot's details never show it.
        assertFalse(taskSummaryIsEmpty(true, true, none, false, none, none, none, none, none))
        // Not while the questions or the triggers are still being read, nor when the triggers failed.
        assertFalse(taskSummaryIsEmpty(false, false, none, false, none, none, none, none, none))
        assertFalse(taskSummaryIsEmpty(false, true, null, false, none, none, none, none, none))
        assertFalse(taskSummaryIsEmpty(false, true, none, true, none, none, none, none, none))
        // Any question, background task, change, sub-task, file or trigger is content.
        assertFalse(taskSummaryIsEmpty(false, true, listOf("trigger"), false, none, none, none, none, none))
        for (filled in 0 until 5) {
            val content = Array<Collection<*>>(5) { if (it == filled) listOf("row") else none }
            assertFalse("content $filled", taskSummaryIsEmpty(false, true, none, false, *content))
        }
    }

    @Test fun archiveIsOffForAnArchivedTaskAndWithoutPermission() {
        assertTrue(taskSummaryCanArchive(archived = false, canArchive = true))
        assertFalse(taskSummaryCanArchive(archived = true, canArchive = true))
        assertFalse(taskSummaryCanArchive(archived = false, canArchive = false))
    }
}
