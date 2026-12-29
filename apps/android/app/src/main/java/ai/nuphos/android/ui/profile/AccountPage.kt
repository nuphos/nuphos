package ai.nuphos.android.ui.profile

import androidx.compose.ui.semantics.contentDescription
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
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.ColorFilter
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosBackButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.graphics.graphicsLayer
import kotlinx.coroutines.launch

/**
 * The Account sheet, as iOS presents ProfileSheet with `.sheet`: it rises from the bottom to the
 * large detent, leaves an 8dp gap under the status bar, has 38dp top corners and no drag indicator, and closes on swipe down, system back or [content]'s `close`.
 * Pages pushed inside it ([PushedPage]) stack within the sheet like the iOS NavigationStack.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountSheet(onDismiss: () -> Unit, content: @Composable (close: () -> Unit) -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("account-sheet"),
        sheetState = state,
        shape = RoundedCornerShape(topStart = 38.dp, topEnd = 38.dp),
        dragHandle = null,
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = { WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal) },
    ) {
        Box(Modifier.fillMaxSize()) {
            content { scope.launch { state.hide() }.invokeOnCompletion { onDismiss() } }
        }
    }
}

/**
 * A page pushed over the one below it inside [AccountSheet], as the iOS Account stack: a
 * [NuphosSheetHeader] (inline centred title, a glass circle at the start: X for the root page,
 * chevron for a pushed one) and the system back gesture. A page composed later covers the ones before it, and back pops it.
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
    // A pushed page crossfades in over the one below and out again on back, like Grok Bot's sheet pages: no slide.
    val fade = remember { androidx.compose.animation.core.Animatable(if (root) 1f else 0f) }
    var leaving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { if (!root) fade.animateTo(1f, androidx.compose.animation.core.tween(120, delayMillis = 30)) }
    val pop = {
        if (!leaving) {
            leaving = true
            scope.launch { fade.animateTo(0f, androidx.compose.animation.core.tween(90)); onBack() }
            Unit
        }
    }
    val back = if (root) onBack else pop
    // The sheet itself handles back for its root page (it animates closed).
    if (!root) BackHandler(enabled = !leaving, onBack = pop)
    Surface(Modifier.fillMaxSize().graphicsLayer { alpha = fade.value }, color = MaterialTheme.colorScheme.background) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(
          modifier = Modifier.fillMaxSize(),
          // This page paints its own surface, whatever sheet it is pushed in.
          canvas = MaterialTheme.colorScheme.background,
          header = {
            // The root shows no title, as the iOS Account root (`.navigationTitle("")`); its name stays as
            // its accessibility heading. A pushed page shows its name, as the iOS navigation bar does.
            NuphosSheetHeader(
                title = if (root) "" else title,
                titleModifier = Modifier.testTag(titleTag).semantics { contentDescription = title },
                leading = {
                    if (root) NuphosCloseButton(onClick = back, contentDescription = closeLabel, modifier = Modifier.testTag(backTag))
                    else NuphosBackButton(onClick = back, contentDescription = stringResource(R.string.chats_back), modifier = Modifier.testTag(backTag))
                },
                actions = { actions?.invoke() },
            )
          },
        ) {
            Column(Modifier.fillMaxSize()) { content() }
        }
    }
}
