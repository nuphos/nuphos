package ai.nuphos.android.ui.profile

import ai.nuphos.android.R
import ai.nuphos.android.model.ConnectedTools
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

internal sealed interface ToolsLoad {
    data object Loading : ToolsLoad
    data class Ready(val rows: List<ConnectedTools.Row>) : ToolsLoad
    /** A backend from before the list, or a sign-in that may not read it. */
    data object Hidden : ToolsLoad
    data object Failed : ToolsLoad
}

internal data class ConnectedToolsState(
    val load: ToolsLoad = ToolsLoad.Loading,
    /** The id of the tool being disconnected. */
    val disconnecting: String? = null,
    val notice: DevicesNotice? = null,
) {
    fun without(id: String) = if (load is ToolsLoad.Ready) copy(load = ToolsLoad.Ready(load.rows.filter { it.id != id })) else this
}

/** The AI tools connected to the account. [onDisconnect] is asked to confirm. */
@Composable
internal fun ConnectedToolsSection(state: ConnectedToolsState, onDisconnect: (ConnectedTools.Row) -> Unit, onRetry: () -> Unit) {
    if (state.load == ToolsLoad.Hidden) return
    DevicesSection(
        title = stringResource(R.string.profile_tools_title),
        footer = if (state.notice == null) stringResource(R.string.profile_tools_intro) else null,
        notice = state.notice,
        noticeTag = "tools-notice",
    ) {
        when (val load = state.load) {
            ToolsLoad.Loading, ToolsLoad.Hidden -> DevicesLoadingRow()
            ToolsLoad.Failed -> DevicesFailedRow(stringResource(R.string.profile_tools_load_failed), onRetry)
            is ToolsLoad.Ready -> {
                if (load.rows.isEmpty()) DevicesRow(first = true) { DevicesRowMessage(stringResource(R.string.profile_tools_empty)) }
                load.rows.forEachIndexed { index, tool ->
                    DevicesRow(first = index == 0) {
                        DevicesRowText(tool.name, listOfNotNull(tool.place, ConnectedTools.connected(tool), ConnectedTools.lastUsed(tool)))
                        DevicesButton(
                            stringResource(if (state.disconnecting == tool.id) R.string.profile_tools_disconnecting else R.string.profile_tools_disconnect),
                            Modifier.testTag("tool-disconnect-${tool.id}"),
                            enabled = state.disconnecting == null,
                        ) { onDisconnect(tool) }
                    }
                }
            }
        }
    }
}

/** A message with Retry at its end. */
@Composable
internal fun DevicesFailedRow(message: String, onRetry: () -> Unit) = DevicesRow(first = true, verticalPadding = 2.dp) {
    DevicesRowMessage(message, modifier = Modifier.padding(vertical = 8.dp))
    DevicesButton(stringResource(R.string.profile_retry), onClick = onRetry)
}
