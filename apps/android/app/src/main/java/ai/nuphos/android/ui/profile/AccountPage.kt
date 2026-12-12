package ai.nuphos.android.ui.profile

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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch

/** True while composing directly inside [AccountSheet]: pages push as layers within the sheet. */
private val LocalSheetPages = staticCompositionLocalOf { false }

/** The iOS large-detent sheet geometry: the gap left above it under the status bar and its top corners. */
internal object AccountSheetMetrics {
    const val TOP_GAP = 10
    const val CORNER_RADIUS = 38
}

/**
 * The Account sheet, as iOS presents ProfileSheet with `.sheet`: it rises from the bottom to the
 * large detent, leaves a gap under the status bar, has rounded top corners and no drag indicator
 * (iOS hides it with a single detent), and closes on swipe down, system back or [content]'s `close`.
 * Pages pushed inside it ([PushedPage]) stack within the sheet like the iOS NavigationStack.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountSheet(onDismiss: () -> Unit, content: @Composable (close: () -> Unit) -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val corner = AccountSheetMetrics.CORNER_RADIUS.dp
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        modifier = Modifier
            .windowInsetsPadding(WindowInsets.statusBars)
            .padding(top = AccountSheetMetrics.TOP_GAP.dp)
            .testTag("account-sheet"),
        sheetState = state,
        shape = RoundedCornerShape(topStart = corner, topEnd = corner),
        containerColor = MaterialTheme.colorScheme.background,
        dragHandle = null,
        contentWindowInsets = { WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal) },
    ) {
        CompositionLocalProvider(LocalSheetPages provides true) {
            Box(Modifier.fillMaxSize()) {
                content { scope.launch { state.hide() }.invokeOnCompletion { onDismiss() } }
            }
        }
    }
}

/**
 * A page pushed over the one below it, as the iOS Account stack: inline centred title, a leading
 * control (X for the root page, back arrow for a pushed one) and the system back gesture. Inside
 * [AccountSheet] it is a layer within the sheet; elsewhere it is a full-screen Dialog window, and
 * Dialog windows stack, so a page opened from another page covers it and back reveals it again.
 */
@Composable
internal fun PushedPage(
    title: String,
    onBack: () -> Unit,
    root: Boolean = false,
    titleTag: String = "account-page-title",
    backTag: String = "account-page-back",
    content: @Composable ColumnScope.() -> Unit,
) {
    if (LocalSheetPages.current) {
        // The sheet itself handles back for its root page (it animates closed).
        if (!root) BackHandler(onBack = onBack)
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            CompositionLocalProvider(LocalSheetPages provides false) {
                PageColumn(Modifier.fillMaxSize(), title, onBack, root, titleTag, backTag, content)
            }
        }
        return
    }
    Dialog(
        onDismissRequest = onBack,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            PageColumn(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding(), title, onBack, root, titleTag, backTag, content)
        }
    }
}

@Composable
private fun PageColumn(
    modifier: Modifier,
    title: String,
    onBack: () -> Unit,
    root: Boolean,
    titleTag: String,
    backTag: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier) {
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
                modifier = Modifier.padding(horizontal = 48.dp).testTag(titleTag))
        }
        content()
    }
}
