package ai.nuphos.android.data

import ai.nuphos.android.data.ConversationActions.segment
import ai.nuphos.android.model.TeamBoard
import ai.nuphos.android.model.TeamBoardFolder
import ai.nuphos.android.model.TeamBoardFoldersEnvelope
import ai.nuphos.android.model.TeamBoardItem
import ai.nuphos.android.model.TeamBoardItemsEnvelope
import ai.nuphos.android.model.TeamBoardRunner
import ai.nuphos.android.model.TeamBoardRunnersEnvelope
import ai.nuphos.android.model.TeamBoardSummary
import ai.nuphos.android.model.TeamBoardsEnvelope

/** One team's Boards, as iOS `TeamBoardsAPI`: `/teams/:teamId/boards` and `/teams/:teamId/board-folders`. */
internal class TeamBoardsApi(
    teamId: String,
    private val send: suspend (method: String, path: String, body: JsonValue?) -> String,
) {
    constructor(token: String, teamId: String) : this(teamId, { method, path, body ->
        AgentChatApi.send(method, path, token, body = body, encodedPath = true, timeoutSeconds = 20)
    })

    private val team = "teams/${segment(teamId)}"
    private fun board(id: String) = "$team/boards/${segment(id)}"

    private fun item(boardId: String, itemId: String): String {
        require(isItemId(itemId)) { "Not a Board item id" }
        return "${board(boardId)}/items/$itemId"
    }

    private suspend inline fun <reified T> read(method: String, path: String, body: JsonValue? = null): T =
        Http.json.decodeFromString<T>(send(method, path, body))

    suspend fun list(): List<TeamBoardSummary> = read<TeamBoardsEnvelope>("GET", "$team/boards").boards

    /** No folders from a backend older than `/board-folders`. */
    suspend fun folders(): List<TeamBoardFolder> = try {
        read<TeamBoardFoldersEnvelope>("GET", "$team/board-folders").folders
    } catch (e: AgentChatApi.Conflict.Other) {
        if (isMissingRoute(e)) emptyList() else throw e
    }

    suspend fun get(boardId: String): TeamBoard = read("GET", board(boardId))

    suspend fun setPinned(boardId: String, pinned: Boolean): TeamBoardSummary =
        read(if (pinned) "PUT" else "DELETE", "${board(boardId)}/pin")

    suspend fun items(boardId: String): List<TeamBoardItem> =
        read<TeamBoardItemsEnvelope>("GET", "${board(boardId)}/items").items

    suspend fun createItem(boardId: String, data: JsonValue): TeamBoardItem =
        read("POST", "${board(boardId)}/items", JsonValue.obj("data" to data))

    suspend fun updateItem(boardId: String, itemId: String, version: Int, data: JsonValue): TeamBoardItem =
        read("PATCH", item(boardId, itemId), JsonValue.obj("version" to JsonValue.Number(version.toDouble()), "data" to data))

    suspend fun deleteItem(boardId: String, itemId: String, version: Int) {
        send("DELETE", item(boardId, itemId), JsonValue.obj("version" to JsonValue.Number(version.toDouble())))
    }

    /** No runners from a backend older than them. */
    suspend fun runners(boardId: String): List<TeamBoardRunner> = try {
        read<TeamBoardRunnersEnvelope>("GET", "${board(boardId)}/runners").runners
    } catch (e: AgentChatApi.Conflict.Other) {
        if (isMissingRoute(e)) emptyList() else throw e
    }

    suspend fun runRunner(boardId: String, runnerId: String) {
        send("POST", "${board(boardId)}/runners/${segment(runnerId)}/run", null)
    }

    companion object {
        private val ITEM_ID = Regex("[A-Za-z0-9_-]{1,128}")

        /** Whether [id] is well formed. The server makes them UUIDs. */
        fun isItemId(id: String): Boolean = ITEM_ID.matches(id)

        fun isAccessDenied(error: Throwable): Boolean = error is NuphosApi.Failure.Unauthorized ||
            error.serverStatus() in setOf(401, 403) || error.serverCode() in setOf("forbidden", "unauthorized")

        fun isBoardMissing(error: Throwable): Boolean =
            error.serverStatus() == 404 || error.serverCode() in setOf("board_not_found", "not_found")

        private fun isMissingRoute(error: AgentChatApi.Conflict.Other): Boolean = error.code == "route_not_found" ||
            (error.status == 404 && (error.code == "not_found" || error.message.orEmpty().startsWith("Route GET ")))
    }
}
