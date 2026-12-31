package ai.nuphos.android.session

import ai.nuphos.android.data.TeamBoardsApi
import ai.nuphos.android.model.TeamBoardFolder
import ai.nuphos.android.model.TeamBoardOrder
import ai.nuphos.android.model.TeamBoardSummary
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/** One team's Boards and folders, shared by the Boards tab and the open Board (iOS `TeamBoardsStore`). */
internal class TeamBoardsStore(val api: TeamBoardsApi) {
    var boards by mutableStateOf<List<TeamBoardSummary>>(emptyList())
        private set
    var folders by mutableStateOf<List<TeamBoardFolder>>(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    var loading by mutableStateOf(false)
        private set

    /** The list could not be read and there is nothing to show instead. */
    var failed by mutableStateOf(false)
        private set
    var foldersFailed by mutableStateOf(false)
        private set
    private var collapsed by mutableStateOf(emptySet<String>())
    private var pinning = emptySet<String>()

    val pinned: List<TeamBoardSummary> by derivedStateOf { TeamBoardOrder.pinned(boards) }
    val entries: List<TeamBoardOrder.Entry> by derivedStateOf { TeamBoardOrder.topLevel(boards, folders) }

    fun isExpanded(folderId: String): Boolean = folderId !in collapsed

    fun toggleFolder(folderId: String) {
        collapsed = if (folderId in collapsed) collapsed - folderId else collapsed + folderId
    }

    suspend fun refresh() {
        if (loading) return
        loading = true
        try {
            coroutineScope {
                val list = async { attempt { api.list() } }
                val filed = async { attempt { api.folders() } }
                var denied = false
                list.await().onSuccess {
                    boards = it
                    failed = false
                    loaded = true
                }.onFailure {
                    denied = TeamBoardsApi.isAccessDenied(it)
                    if (denied) {
                        boards = emptyList()
                        folders = emptyList()
                    }
                    // A list already shown stays; the next refresh may bring it up to date.
                    if (boards.isEmpty()) failed = true
                }
                filed.await().onSuccess {
                    if (!denied) folders = it
                    foldersFailed = false
                }.onFailure { foldersFailed = !denied }
            }
        } finally {
            loading = false
        }
    }

    /** Pins or unpins [board] for the whole team. A failure leaves the list as it was; a refresh reconciles it. */
    suspend fun togglePin(board: TeamBoardSummary) {
        if (board.id in pinning) return
        pinning = pinning + board.id
        try {
            attempt { api.setPinned(board.id, !board.isPinned) }
                .onSuccess { updated -> boards = boards.map { if (it.id == updated.id) updated else it } }
        } finally {
            pinning = pinning - board.id
        }
    }
}

/** [runCatching] that leaves a cancelled coroutine cancelled. */
internal suspend fun <T> attempt(call: suspend () -> T): Result<T> = try {
    Result.success(call())
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    Result.failure(e)
}
