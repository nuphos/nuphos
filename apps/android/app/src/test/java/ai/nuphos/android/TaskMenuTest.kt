package ai.nuphos.android

import ai.nuphos.android.ui.chat.TaskMenu
import ai.nuphos.android.ui.chat.TaskMenu.Item.*
import org.junit.Assert.assertEquals
import org.junit.Test

/** The Task's More menu follows iOS `taskOptions` in ConversationView.swift. */
class TaskMenuTest {
    private fun items(
        isNew: Boolean = false, owner: Boolean = true, canManage: Boolean = true, shareable: Boolean = true,
        hasLink: Boolean = true, canWatch: Boolean = true, canChooseRuntime: Boolean = true, canArchive: Boolean = true,
    ) = TaskMenu.items(isNew, owner, canManage, shareable, hasLink, canWatch, canChooseRuntime, canArchive)

    @Test fun theOwnerGetsEveryItemInTheIosOrder() {
        assertEquals(listOf(WorkTools, Share, CopyLink, CopyId, Watch, Rename, SwitchRuntime, Archive), items())
    }

    @Test fun workToolsReplacesTheSeparateDesktopAndBrowserTabsItems() {
        assertEquals(1, items().count { it == WorkTools })
        assertEquals(TaskMenu.Item.entries.size, items().size)
    }

    @Test fun someoneElsesTaskHasNoWorkToolsRenameOrRuntime() {
        assertEquals(listOf(Share, CopyLink, CopyId, Watch, Archive), items(owner = false, canManage = false))
    }

    @Test fun anOwnerWhoCannotManageItHasNoWorkTools() {
        assertEquals(listOf(Share, CopyLink, CopyId, Watch, Archive),
            items(canManage = false))
    }

    @Test fun shareWaitsForTheTaskToLoad() {
        // The caller passes `shareable` only once the Task has loaded without an error.
        assertEquals(listOf(WorkTools, CopyLink, CopyId, Watch, Rename, SwitchRuntime, Archive), items(shareable = false))
    }

    @Test fun aNewTaskHasNoWorkToolsOrCopyItems() {
        assertEquals(listOf(Share, Watch, Rename, SwitchRuntime, Archive), items(isNew = true))
    }

    @Test fun switchRuntimeNeedsAPicker() {
        assertEquals(false, SwitchRuntime in items(canChooseRuntime = false))
    }

    @Test fun onlyABotAsksBeforeArchiving() {
        assertEquals(TaskMenu.Archive.Now, TaskMenu.archive(isBot = false, archived = false))
        assertEquals(TaskMenu.Archive.ConfirmBot, TaskMenu.archive(isBot = true, archived = false))
    }

    @Test fun anArchivedBotIsRestoredAtOnceLikeATask() {
        assertEquals(TaskMenu.Archive.Restore, TaskMenu.archive(isBot = false, archived = true))
        assertEquals(TaskMenu.Archive.Restore, TaskMenu.archive(isBot = true, archived = true))
    }
}
