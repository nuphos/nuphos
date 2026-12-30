package ai.nuphos.android.ui.components

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetDefaults
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetState
import androidx.compose.material3.contentColorFor
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.ime
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.launch

/**
 * The enclosing sheet's slide-out: runs `after` once the sheet has finished collapsing. A sheet taken out of the
 * composition by its caller's state disappears at once, with no exit animation, so a close button calls this
 * (through [rememberAnimatedDismiss]) and lets the caller's own dismissal follow the animation, as a swipe does.
 */
val LocalSheetHide = staticCompositionLocalOf<((() -> Unit) -> Unit)?> { null }

/** [onDismiss] after the enclosing sheet has collapsed; plain [onDismiss] outside a [NuphosModalBottomSheet]. */
@Composable
fun rememberAnimatedDismiss(onDismiss: () -> Unit): () -> Unit {
    val hide = LocalSheetHide.current ?: return onDismiss
    return { hide(onDismiss) }
}

/**
 * False while the keyboard that was up when a sheet was asked for is still going away. A sheet's new window starts
 * with that keyboard's inset and loses it as it opens, so it would rise past its place and drop back.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun keyboardPutAway(): Boolean {
    val view = LocalView.current
    val keyboard = LocalSoftwareKeyboardController.current
    val density = LocalDensity.current
    val ime = WindowInsets.ime
    var away by remember {
        mutableStateOf(ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) != true)
    }
    if (!away) LaunchedEffect(Unit) {
        keyboard?.hide()
        // A floating or stubborn keyboard must not keep the sheet from opening.
        withTimeoutOrNull(KEYBOARD_WAIT_MS) {
            snapshotFlow { ime.getBottom(density) to ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) }
                .first { (height, visible) -> height == 0 && visible != true }
        }
        away = true
    }
    return away
}

private const val KEYBOARD_WAIT_MS = 600L

/** [ModalBottomSheet] that also offers [LocalSheetHide], so a close button can collapse it before it is dismissed. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NuphosModalBottomSheet(
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    sheetState: SheetState = rememberModalBottomSheetState(),
    shape: Shape = BottomSheetDefaults.ExpandedShape,
    containerColor: Color = BottomSheetDefaults.ContainerColor,
    contentColor: Color = contentColorFor(containerColor),
    tonalElevation: Dp = 0.dp,
    scrimColor: Color = BottomSheetDefaults.ScrimColor,
    dragHandle: (@Composable () -> Unit)? = { BottomSheetDefaults.DragHandle() },
    contentWindowInsets: @Composable () -> WindowInsets = { BottomSheetDefaults.windowInsets },
    properties: ModalBottomSheetProperties = ModalBottomSheetDefaults.properties,
    content: @Composable ColumnScope.() -> Unit,
) {
    if (!keyboardPutAway()) return
    val scope = rememberCoroutineScope()
    val hide = remember(sheetState, scope) {
        { after: () -> Unit -> scope.launch { sheetState.hide() }.invokeOnCompletion { after() }; Unit }
    }
    ModalBottomSheet(
        onDismissRequest = onDismissRequest,
        // A tall sheet stops short of the status bar, as an iOS page sheet does; a short one is unaffected.
        modifier = modifier.windowInsetsPadding(WindowInsets.statusBars).padding(top = 8.dp),
        sheetState = sheetState,
        shape = shape,
        containerColor = containerColor,
        contentColor = contentColor,
        tonalElevation = tonalElevation,
        scrimColor = scrimColor,
        dragHandle = dragHandle,
        contentWindowInsets = contentWindowInsets,
        properties = properties,
    ) {
        CompositionLocalProvider(LocalSheetHide provides hide, LocalNuphosSheetContainer provides containerColor) { content() }
    }
}
