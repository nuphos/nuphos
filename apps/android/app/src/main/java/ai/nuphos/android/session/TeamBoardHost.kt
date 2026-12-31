package ai.nuphos.android.session

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.TeamBoardsApi
import ai.nuphos.android.data.serverCode
import kotlinx.coroutines.CancellationException

/**
 * The app's side of `window.nuphos.board`: answers an open Board's page, for that Board's own items only.
 * The page is untrusted, so each request is checked here and writes are limited (iOS `TeamBoardHost`).
 */
internal class TeamBoardHost(
    private val boardId: String,
    private val api: TeamBoardsApi,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private class Refused(val code: String, override val message: String) : Exception()

    private var writes = emptyList<Long>()

    /** The `result` message for [request]. */
    suspend fun handle(request: TeamBoardSandbox.Request): JsonValue = try {
        TeamBoardSandbox.result(request.id, run(request))
    } catch (e: CancellationException) {
        throw e
    } catch (e: Refused) {
        TeamBoardSandbox.failure(request.id, e.code, e.message)
    } catch (e: Exception) {
        TeamBoardSandbox.failure(request.id, e.serverCode() ?: "error", e.message.orEmpty())
    }

    private suspend fun run(request: TeamBoardSandbox.Request): JsonValue {
        val args = request.args
        return when (request.op) {
            TeamBoardSandbox.Op.List -> JsonValue.Arr(api.items(boardId).map { it.json })
            TeamBoardSandbox.Op.Get -> {
                val id = itemId(args.getOrNull(0))
                (api.items(boardId).firstOrNull { it.id == id } ?: throw Refused("not_found", "Item not found")).json
            }
            TeamBoardSandbox.Op.Create -> {
                val data = data(args.getOrNull(0))
                countWrite()
                api.createItem(boardId, data).json
            }
            TeamBoardSandbox.Op.Update -> {
                val id = itemId(args.getOrNull(0))
                val version = version(args.getOrNull(1))
                val data = data(args.getOrNull(2))
                countWrite()
                api.updateItem(boardId, id, version, data).json
            }
            TeamBoardSandbox.Op.Remove -> {
                val id = itemId(args.getOrNull(0))
                val version = version(args.getOrNull(1))
                countWrite()
                api.deleteItem(boardId, id, version)
                JsonValue.Null
            }
        }
    }

    private fun itemId(value: JsonValue?): String =
        value?.stringValue?.takeIf(TeamBoardsApi::isItemId) ?: throw Refused("invalid_request", "id")

    private fun version(value: JsonValue?): Int =
        value?.numberValue?.takeIf { it >= 1 && it == it.toInt().toDouble() }?.toInt() ?: throw Refused("invalid_request", "version")

    private fun data(value: JsonValue?): JsonValue =
        value as? JsonValue.Obj ?: throw Refused("invalid_request", "data")

    private fun countWrite() {
        val at = now()
        writes = writes.filter { it > at - 60_000 }
        if (writes.size >= TeamBoardSandbox.WRITES_PER_MINUTE) {
            throw Refused("rate_limited", "Too many writes; try again in a minute.")
        }
        writes = writes + at
    }
}
