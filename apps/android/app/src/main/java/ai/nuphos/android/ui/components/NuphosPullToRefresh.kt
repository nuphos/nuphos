package ai.nuphos.android.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/** A list that pulling down reloads with [refresh]: Material's gesture, with iOS's bare spinner above the list. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NuphosPullToRefresh(refresh: suspend () -> Unit, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    val scope = rememberCoroutineScope()
    val state = rememberPullToRefreshState()
    var refreshing by remember { mutableStateOf(false) }
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = { scope.launch { refreshing = true; try { refresh() } finally { refreshing = false } } },
        modifier = modifier,
        state = state,
        indicator = {
            val shown = refreshing || state.distanceFraction > 0f
            if (shown) Box(Modifier.align(Alignment.TopCenter).padding(top = LocalNuphosChromeInsets.current.calculateTopPadding()).graphicsLayer {
                val pulled = state.distanceFraction.coerceIn(0f, 1f)
                alpha = pulled
                translationY = (pulled - 1f) * 20.dp.toPx()
            }) { NuphosSpinner(Modifier.padding(vertical = 10.dp)) }
        },
        content = content,
    )
}
