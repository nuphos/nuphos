package ai.nuphos.android.model

import ai.nuphos.android.data.Instants
import ai.nuphos.android.data.JsonValue
import java.text.Collator
import java.time.Instant
import kotlinx.serialization.Serializable

/** A team Board as the list names it. Its page and items load when it opens. */
@Serializable
data class TeamBoardSummary(
    val id: String,
    val title: String = "",
    val folderId: String? = null,
    /** Its place among its neighbours; unset until somebody moves it on Desktop. */
    val position: Double? = null,
    val pinnedAt: String? = null,
    /** `view` or `edit`, as the backend says for this member; unset from one without per-Board permissions. */
    val access: String? = null,
) {
    val isPinned: Boolean get() = pinnedAt != null
}

/** One Board with its page. */
@Serializable
data class TeamBoard(val id: String, val title: String = "", val html: String = "", val access: String? = null)

/** The Board's own answer; the team role only where the backend gives none (iOS `TeamBoardSummary.canEdit`). */
internal fun canEditBoard(access: String?, teamWriter: Boolean): Boolean = access?.let { it == "edit" } ?: teamWriter

/** A shared record a Board's page reads and writes. Every change names the version it started from. */
@Serializable
data class TeamBoardItem(val id: String, val version: Int, val data: JsonValue = JsonValue.Null) {
    internal val json: JsonValue get() = JsonValue.obj(
        "id" to JsonValue.Str(id),
        "version" to JsonValue.Number(version.toDouble()),
        "data" to data,
    )
}

@Serializable
data class TeamBoardFolder(val id: String, val name: String = "", val position: Double? = null)

@Serializable
data class TeamBoardRunner(val id: String, val running: Boolean = false)

@Serializable
internal data class TeamBoardRunnersEnvelope(val runners: List<TeamBoardRunner> = emptyList())

@Serializable
internal data class TeamBoardsEnvelope(val boards: List<TeamBoardSummary> = emptyList())

@Serializable
internal data class TeamBoardFoldersEnvelope(val folders: List<TeamBoardFolder> = emptyList())

@Serializable
internal data class TeamBoardItemsEnvelope(val items: List<TeamBoardItem> = emptyList())

/** The order every client lists Boards in: iOS `TeamBoardOrder`, Desktop `useTeamBoards`. */
internal object TeamBoardOrder {
    sealed interface Entry {
        data class Folder(val folder: TeamBoardFolder, val boards: List<TeamBoardSummary>) : Entry
        data class Board(val board: TeamBoardSummary) : Entry
    }

    /** Pinned Boards, oldest pin first. */
    fun pinned(boards: List<TeamBoardSummary>): List<TeamBoardSummary> =
        boards.filter { it.isPinned }.sortedWith(
            compareBy(nullsLast<Instant>()) { board: TeamBoardSummary -> Instants.parse(board.pinnedAt) }
                .thenBy { it.pinnedAt }
                .then(byTitle),
        )

    /** Folders with their Boards, then Boards in no folder, or in one the list no longer has. */
    fun topLevel(boards: List<TeamBoardSummary>, folders: List<TeamBoardFolder>): List<Entry> {
        val known = folders.mapTo(HashSet()) { it.id }
        val filed = boards.groupBy { board -> board.folderId?.takeIf { it in known } }
        return (folders.map { Entry.Folder(it, filed[it.id].orEmpty().sortedWith(byPosition)) } +
            filed[null].orEmpty().map { Entry.Board(it) }).sortedWith(byEntry)
    }

    private val labels = Comparator(::compareNatural)
    private val places = nullsLast<Double>()
    private val byTitle = compareBy(labels) { board: TeamBoardSummary -> board.title }.thenBy { it.id }
    private val byPosition = compareBy(places) { board: TeamBoardSummary -> board.position }.then(byTitle)

    private val Entry.position get() = when (this) {
        is Entry.Folder -> folder.position
        is Entry.Board -> board.position
    }
    private val Entry.name get() = when (this) {
        is Entry.Folder -> folder.name
        is Entry.Board -> board.title
    }
    private val Entry.id get() = when (this) {
        is Entry.Folder -> folder.id
        is Entry.Board -> board.id
    }
    private val byEntry = compareBy(places) { entry: Entry -> entry.position }
        .thenBy { it is Entry.Board }
        .thenBy(labels) { it.name }
        .thenBy { it.id }
}

private val RUN = Regex("[0-9]+|[^0-9]+")

/** Finder's order for names: the language's own letters, with digits as numbers, so "Sprint 9" is before "Sprint 14". */
internal fun compareNatural(a: String, b: String): Int {
    val collator = Collator.getInstance()
    val left = RUN.findAll(a).map { it.value }.toList()
    val right = RUN.findAll(b).map { it.value }.toList()
    for ((x, y) in left.zip(right)) {
        val xNumber = x[0] in '0'..'9'
        val yNumber = y[0] in '0'..'9'
        val order = when {
            xNumber && yNumber -> compareValuesBy(x.trimStart('0'), y.trimStart('0'), { it.length }, { it })
            xNumber != yNumber -> if (xNumber) -1 else 1
            else -> collator.compare(x, y)
        }
        if (order != 0) return order
    }
    return left.size.compareTo(right.size)
}
