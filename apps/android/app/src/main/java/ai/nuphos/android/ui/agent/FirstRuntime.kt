package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import ai.nuphos.android.ui.LocalAgentStore
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Memory
import androidx.compose.runtime.*
import androidx.compose.ui.res.stringResource

/** Guidance shown while the workspace has no runtime. A Box still coming up is awaited, not sent to Desktop. */
@Composable
fun FirstRuntimePrompt() {
    val store = LocalAgentStore.current
    val box = store.startingBox
    if (box == null) {
        var guide by remember { mutableStateOf(false) }
        if (guide) ConnectComputerFlow { guide = false }
        EmptyState(
            icon = Icons.Outlined.Memory,
            title = stringResource(R.string.agent_first_runtime_title),
            body = stringResource(R.string.agent_first_runtime_body),
            action = stringResource(R.string.box_connect),
            onAction = { guide = true },
        )
        return
    }
    // Home's periodic refresh reads the runtimes and devices again while none is usable and a Box is
    // creating, connecting or running, which covers every Box shown here, until its runtimes are listed.
    EmptyState(
        icon = Icons.Outlined.Memory,
        title = stringResource(R.string.agent_first_runtime_starting_title, box),
        body = stringResource(R.string.agent_first_runtime_starting_body),
    )
}
