package ai.nuphos.android.ui.workspace

import ai.nuphos.android.R
import ai.nuphos.android.session.WorkspaceSetupStore
import ai.nuphos.android.ui.chats.Group
import ai.nuphos.android.ui.chats.Grouped
import ai.nuphos.android.ui.chats.GroupedColors
import ai.nuphos.android.ui.chats.GroupedNameField
import ai.nuphos.android.ui.chats.GroupedSheetBar
import ai.nuphos.android.ui.chats.LocalGroupedColors
import ai.nuphos.android.ui.chats.Line
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

/**
 * The team switcher's Create team, as iOS's `CreateTeamSheet` (`TeamPickerView.swift`): Cancel and Create around an
 * inline title, and a Form with only the team name, focused on open. Joining a team stays in [WorkspaceSetupSheet], as on
 * iOS. It writes through the shared [WorkspaceSetupStore], so a create whose result is unknown shows the same review of
 * saved teams as setup does, instead of leaving Create disabled with no way out.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CreateTeamSheet(store: WorkspaceSetupStore, onDismiss: () -> Unit) {
    var name by remember { mutableStateOf("") }
    val state = store.state
    val focus = remember { FocusRequester() }
    DisposableEffect(store) {
        store.open()
        onDispose { store.close() }
    }
    // `.interactiveDismissDisabled(saving)`.
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { it != SheetValue.Hidden || !state.busy })
    // A Form: the cards on the canvas, as the other grouped sheets.
    val colors = GroupedColors(sheet = MaterialTheme.colorScheme.background, card = MaterialTheme.colorScheme.surface)
    CompositionLocalProvider(LocalGroupedColors provides colors) {
        ModalBottomSheet(onDismissRequest = { if (!state.busy) onDismiss() }, sheetState = sheet, containerColor = colors.sheet) {
            // Inside the sheet, after the field is composed in the sheet's window: from outside, the request runs first and is lost.
            LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
            Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).testTag("create-team-sheet")) {
                GroupedSheetBar(stringResource(R.string.shell_create_workspace), "create-team", state.busy,
                    canCreate = !state.reviewRequired && WorkspaceSetupStore.isValidName(name), onCancel = onDismiss) { store.create(name) }
                Column(Modifier.padding(horizontal = Grouped.margin)) {
                    Group(null, top = Grouped.firstGap) {
                        GroupedNameField(name, stringResource(R.string.shell_workspace_name), "create-team-name",
                            enabled = !state.busy && !state.reviewRequired, modifier = Modifier.focusRequester(focus)) { name = it }
                        // `if let failure { Text(failure).foregroundStyle(.red) }`, a row of the same section.
                        state.error?.let {
                            Line(Modifier.testTag("create-team-error")) { Text(it, style = IosText.body, color = MaterialTheme.colorScheme.error) }
                        }
                    }
                }
                if (state.reviewRequired) {
                    Column(Modifier.fillMaxWidth().padding(20.dp).testTag("create-team-review"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        state.message?.let { Text(it) }
                        WorkspaceReview(store)
                    }
                }
            }
        }
    }
}
