package ai.nuphos.android.ui.agent

import androidx.compose.ui.res.painterResource
import ai.nuphos.android.ui.components.NuphosBackButton
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
internal fun RuntimePickerHeader(title: String = stringResource(R.string.agent_choose_runtime), enabled: Boolean = true, onBack: (() -> Unit)? = null, onClose: () -> Unit) {
    val close = @Composable { NuphosCloseButton(onClick = onClose, enabled = enabled, contentDescription = stringResource(R.string.agent_close_runtime_picker)) }
    NuphosSheetHeader(
        title = title,
        leading = if (onBack == null) close else ({ NuphosBackButton(onClick = onBack, enabled = enabled, contentDescription = stringResource(R.string.plans_back)) }),
        actions = { if (onBack != null) close() },
    )
}
