package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosProgressBar
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.R
import ai.nuphos.android.phone.DownloadStatus
import ai.nuphos.android.phone.RuntimeDelivery.Failure
import ai.nuphos.android.phone.RuntimeDownload
import android.app.Activity
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

@Composable
internal fun PhoneDownloadControls(status: DownloadStatus, download: RuntimeDownload, cancel: () -> Unit) {
    val context = LocalContext.current
    fun size(bytes: Long) = Formatter.formatShortFileSize(context, bytes)
    var confirming by rememberSaveable { mutableIntStateOf(0) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {
        download.confirmationResult(confirming, it.resultCode == Activity.RESULT_OK)
        confirming = 0
    }
    val label = when (status) {
        DownloadStatus.Checking -> stringResource(R.string.phone_dl_check)
        DownloadStatus.Waiting -> stringResource(R.string.phone_dl_wait)
        DownloadStatus.Metered -> stringResource(R.string.phone_dl_metered)
        DownloadStatus.Installing -> stringResource(R.string.phone_dl_install)
        is DownloadStatus.Confirm -> if (status.total > 0) stringResource(R.string.phone_dl_play_size, size(status.total))
            else stringResource(R.string.phone_dl_play)
        is DownloadStatus.Progress -> status.fraction?.let {
            stringResource(R.string.phone_dl_progress, (it * 100).roundToInt(), size(status.received), size(status.total))
        } ?: stringResource(R.string.phone_dl_unknown, size(status.received))
        is DownloadStatus.Failed -> stringResource(when (status.reason) {
            Failure.Network -> R.string.phone_dl_network
            Failure.Storage -> R.string.phone_dl_storage
            Failure.Unsupported -> R.string.phone_dl_unsupported
            Failure.Other -> R.string.phone_dl_failed
        })
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.phone_runtime_this_phone) + " · " + label,
            modifier = Modifier.testTag("this-phone-download").semantics {
                // Announce a failure without speaking every byte count.
                if (status is DownloadStatus.Failed) liveRegion = LiveRegionMode.Polite
            },
            style = MaterialTheme.typography.bodySmall,
            color = if (status is DownloadStatus.Failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
        if (status is DownloadStatus.Progress) {
            val fraction = status.fraction
            if (fraction == null) NuphosLoading(Modifier.fillMaxWidth())
            else NuphosProgressBar(progress = { fraction }, modifier = Modifier.fillMaxWidth())
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (status != DownloadStatus.Installing) {
                NuphosTextButton(onClick = cancel, modifier = Modifier.testTag("this-phone-download-cancel")) {
                    Text(stringResource(if (status is DownloadStatus.Progress) R.string.phone_dl_cancel else R.string.cancel))
                }
            }
            when (status) {
                is DownloadStatus.Failed -> if (status.reason != Failure.Unsupported) {
                    NuphosTonalButton(onClick = download::retry, modifier = Modifier.testTag("this-phone-download-retry")) {
                        Text(stringResource(R.string.chat_retry))
                    }
                }
                DownloadStatus.Metered -> NuphosTonalButton(onClick = download::approveMetered) { Text(stringResource(R.string.agent_continue)) }
                is DownloadStatus.Confirm -> NuphosTonalButton(onClick = {
                    confirming = status.id
                    download.confirm(status.id, launcher)
                }) { Text(stringResource(R.string.agent_continue)) }
                else -> Unit
            }
        }
    }
}
