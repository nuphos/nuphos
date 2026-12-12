package ai.nuphos.android.ui.profile

import ai.nuphos.android.R
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/**
 * A full-screen page pushed over the one below it, as the iOS Account stack: inline centred title,
 * a leading control (X for the root page, back arrow for a pushed one) and the system back gesture.
 * Dialog windows stack, so a page opened from another page covers it and back reveals it again.
 */
@Composable
internal fun PushedPage(
    title: String,
    onBack: () -> Unit,
    root: Boolean = false,
    titleTag: String = "account-page-title",
    backTag: String = "account-page-back",
    actions: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Dialog(
        onDismissRequest = onBack,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                    IconButton(onClick = onBack, modifier = Modifier.align(Alignment.CenterStart).testTag(backTag)) {
                        if (root) Icon(
                            painterResource(R.drawable.dock_lucide_x),
                            stringResource(R.string.profile_close_account),
                            Modifier.size(16.dp),
                        )
                        else Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.chats_back))
                    }
                    Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(horizontal = if (actions == null) 48.dp else 120.dp).testTag(titleTag))
                    if (actions != null) Box(Modifier.align(Alignment.CenterEnd).widthIn(max = 112.dp)) { actions() }
                }
                content()
            }
        }
    }
}
