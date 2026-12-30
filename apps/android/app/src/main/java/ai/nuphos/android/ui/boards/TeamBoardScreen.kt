package ai.nuphos.android.ui.boards

import ai.nuphos.android.R
import ai.nuphos.android.data.TeamBoardsApi
import ai.nuphos.android.data.serverCode
import ai.nuphos.android.model.TeamBoard
import ai.nuphos.android.model.TeamBoardItem
import ai.nuphos.android.session.TeamBoardHost
import ai.nuphos.android.session.TeamBoardsStore
import ai.nuphos.android.session.attempt
import ai.nuphos.android.ui.components.NuphosButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSecondaryButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosTopBar
import ai.nuphos.android.ui.components.PageLoadFailure
import ai.nuphos.android.ui.theme.NuphosTheme
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One open Board: its page and items, and how the last read went. */
@Stable
internal class TeamBoardDetail(private val api: TeamBoardsApi, private val boardId: String) {
    sealed interface State {
        data object Loading : State
        data object Deleted : State
        data object Failed : State
        data class Open(val board: TeamBoard) : State
    }

    var state by mutableStateOf<State>(State.Loading)
        private set
    /** Unset until they have been read once. */
    var items by mutableStateOf<List<TeamBoardItem>?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    /** Goes up when the page must start over though its HTML is the same. */
    var reloads by mutableIntStateOf(0)
        private set
    /** Goes up each time the page is asked back to its top. */
    var toTop by mutableIntStateOf(0)
        private set

    /** Reads the Board and its items; [restart] also starts its page over. A failed read keeps what is open. */
    suspend fun reload(restart: Boolean) {
        if (loading) return
        loading = true
        try {
            coroutineScope {
                val board = async { attempt { api.get(boardId) } }
                val read = async { attempt { api.items(boardId) } }
                board.await().onSuccess {
                    if (restart) reloads += 1
                    state = State.Open(it)
                }.onFailure {
                    state = when {
                        TeamBoardsApi.isBoardMissing(it) -> State.Deleted
                        TeamBoardsApi.isAccessDenied(it) || state !is State.Open -> State.Failed
                        else -> state
                    }
                }
                read.await().onSuccess { items = it }
            }
        } finally {
            loading = false
        }
    }

    /** A refresh is running, including the runners it started. */
    var refreshing by mutableStateOf(false)
        private set

    /**
     * As Desktop's "Refresh data": an editor's refresh first runs the Board's runners, which write its numbers.
     */
    suspend fun refresh(canEdit: Boolean, onFailed: () -> Unit) {
        if (refreshing) return
        refreshing = true
        try {
            var started = false
            if (canEdit) attempt { startRunners() }.onSuccess { started = it }.onFailure { onFailed() }
            reload(restart = true)
            if (!started) return
            // Android has no change stream for Boards, so wait for the runs and read what they wrote.
            // A run's lease expires, so this ends.
            while (attempt { api.runners(boardId) }.getOrNull()?.any { it.running } == true) delay(2_000)
            reload(restart = false)
        } finally {
            refreshing = false
        }
    }

    /** Starts every runner not already running. False when the Board has none to wait for. */
    private suspend fun startRunners(): Boolean {
        val runners = api.runners(boardId)
        var failure: Throwable? = null
        for (runner in runners.filterNot { it.running }) {
            attempt { api.runRunner(boardId, runner.id) }.onFailure {
                if (it.serverCode() != "board_runner_running") failure = it
            }
        }
        failure?.let { throw it }
        return runners.isNotEmpty()
    }

    /** Asks the open page back to its top. */
    fun scrollToTop() {
        toTop += 1
    }

    /** The page itself could not be shown. */
    fun pageFailed() {
        state = State.Failed
    }
}

/** One Board's page under a title bar (iOS `TeamBoardDetailView`). A [wide] screen keeps the list beside it. */
@Composable
internal fun TeamBoardScreen(boards: TeamBoardsStore, boardId: String, wide: Boolean, canEdit: Boolean, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val detail = remember(boards, boardId) { TeamBoardDetail(boards.api, boardId) }
    val host = remember(boards, boardId) { TeamBoardHost(boardId, boards.api) }
    LaunchedEffect(detail) { detail.reload(restart = false) }
    val reload: () -> Unit = {
        scope.launch {
            detail.refresh(canEdit) { Toast.makeText(context, R.string.boards_refresh_failed, Toast.LENGTH_SHORT).show() }
        }
    }
    val state = detail.state
    val title = (state as? TeamBoardDetail.State.Open)?.board?.title
        ?: boards.boards.firstOrNull { it.id == boardId }?.title
        ?: stringResource(R.string.boards_title)
    val line = NuphosTheme.colors.textPrimary.copy(alpha = 0.08f)
    Column(Modifier.fillMaxSize().background(NuphosTheme.colors.canvas).drawWithContent {
        drawContent()
        if (wide) drawRect(line, size = Size(0.5.dp.toPx(), size.height))
    }.safeDrawingPadding().testTag("boards.detail")) {
        NuphosTopBar(title, onBack = if (wide) null else onBack, backContentDescription = stringResource(R.string.chats_back),
            onTitleClick = detail::scrollToTop, onTitleClickLabel = stringResource(R.string.boards_scroll_to_top)) {
            NuphosIconButton(reload, stringResource(R.string.boards_reload), Modifier.testTag("boards.reload"), enabled = !detail.loading && !detail.refreshing) { tint ->
                if (detail.refreshing) NuphosSpinner()
                else Image(painterResource(R.drawable.failed_turn_retry), contentDescription = null, colorFilter = ColorFilter.tint(tint))
            }
        }
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
            when (state) {
                TeamBoardDetail.State.Loading -> NuphosSpinner(Modifier.testTag("boards.detail.loading"))
                TeamBoardDetail.State.Deleted -> Unavailable(R.string.boards_deleted, wide, onBack, onRetry = null)
                TeamBoardDetail.State.Failed -> Unavailable(R.string.boards_board_failed, wide, onBack, onRetry = reload)
                is TeamBoardDetail.State.Open -> TeamBoardWebView(boardId, state.board.html, detail.items, detail.reloads, detail.toTop, host,
                    onFailed = detail::pageFailed, modifier = Modifier.fillMaxSize())
            }
        }
    }
}

@Composable
private fun Unavailable(@StringRes message: Int, wide: Boolean, onBack: () -> Unit, onRetry: (() -> Unit)?) {
    PageLoadFailure(stringResource(message), tag = "boards.detail.error") {
        if (!wide) NuphosSecondaryButton(stringResource(R.string.boards_all), onBack)
        if (onRetry != null) NuphosButton(stringResource(R.string.try_again), onRetry, Modifier.testTag("boards.detail.retry"))
    }
}
