package ai.nuphos.android.ui.profile

import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.R
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * The Account sheet, as iOS presents ProfileSheet with `.sheet`: it rises from the bottom to the
 * large detent, leaves an 8dp gap under the status bar, has 38dp top corners and no drag indicator
 * (iOS hides it with a single detent), and closes on swipe down, system back or [content]'s `close`.
 * Pages pushed inside it ([PushedPage]) stack within the sheet like the iOS NavigationStack.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountSheet(onDismiss: () -> Unit, content: @Composable (close: () -> Unit) -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars).padding(top = 8.dp).testTag("account-sheet"),
        sheetState = state,
        shape = RoundedCornerShape(topStart = 38.dp, topEnd = 38.dp),
        containerColor = MaterialTheme.colorScheme.background,
        dragHandle = null,
        contentWindowInsets = { WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal) },
    ) {
        Box(Modifier.fillMaxSize()) {
            content { scope.launch { state.hide() }.invokeOnCompletion { onDismiss() } }
        }
    }
}

/**
 * A page pushed over the one below it inside [AccountSheet], as the iOS Account stack: inline
 * centred title, a leading control (X for the root page, back arrow for a pushed one) and the
 * system back gesture. A page composed later covers the ones before it, and back pops it.
 */
@Composable
internal fun PushedPage(
    title: String,
    onBack: () -> Unit,
    root: Boolean = false,
    titleTag: String = "account-page-title",
    backTag: String = "account-page-back",
    /** The root page's X, for a sheet other than Account. */
    closeLabel: String = stringResource(R.string.profile_close_account),
    actions: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    // The sheet itself handles back for its root page (it animates closed).
    if (!root) BackHandler(onBack = onBack)
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize()) {
            // A sheet, so already below the status bar.
            ai.nuphos.android.ui.components.NuphosTopBar(
                background = MaterialTheme.colorScheme.background,
                windowInsets = WindowInsets(0),
                navigation = {
                    if (root) ai.nuphos.android.ui.components.NuphosCloseButton(onClick = onBack, contentDescription = closeLabel, modifier = Modifier.testTag(backTag))
                    else ai.nuphos.android.ui.components.NuphosBackButton(onClick = onBack, contentDescription = stringResource(R.string.chats_back), modifier = Modifier.testTag(backTag))
                },
                actions = { if (actions != null) Box(Modifier.widthIn(max = 112.dp)) { actions() } },
            ) {
                Text(title, style = IosText.headline, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag(titleTag).semantics { heading() })
            }
            content()
        }
    }
}
