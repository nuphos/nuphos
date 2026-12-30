package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted

/**
 * iOS `ContentUnavailableView(title, image: "lucide-message-circle-warning", description:)`: what a chat
 * or a Task shows when its first read failed. [onRetry] adds Android's Try again where the screen has one.
 */
@Composable
internal fun ChatLoadFailed(title: String, detail: String, modifier: Modifier = Modifier, onRetry: (() -> Unit)? = null) {
    Column(modifier.padding(24.dp).testTag("chat-load-failed"), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.chat_lucide_message_circle_warning), null, Modifier.size(44.dp), tint = LocalMuted.current)
        Text(title, style = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold),
            color = MaterialTheme.colorScheme.primary, textAlign = TextAlign.Center)
        Text(detail, style = IosText.subheadline, color = MaterialTheme.colorScheme.secondary, textAlign = TextAlign.Center)
        if (onRetry != null) NuphosTextButton(onClick = onRetry) { Text(stringResource(R.string.try_again)) }
    }
}
