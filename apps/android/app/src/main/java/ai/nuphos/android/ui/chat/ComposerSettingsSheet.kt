package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.R
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

/** The pages a Composer settings sheet pushes, as iOS `ComposerControls` pushes them onto its NavigationStack. */
internal enum class ComposerSettingsPage { Model, Credentials, Computers }

/**
 * iOS `ComposerControls` (CredentialPickerSheet.swift): one "Composer settings" sheet with a close X at the
 * left and a card of rows. Model, Credentials and Computers push a page into the same sheet (Back at the
 * left, Done at the right closes the whole sheet); Back and the system back button return to the rows.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComposerSettingsSheet(
    onDismiss: () -> Unit,
    rows: @Composable ColumnScope.(push: (ComposerSettingsPage) -> Unit) -> Unit,
    page: @Composable (page: ComposerSettingsPage, back: () -> Unit) -> Unit,
) {
    var current by rememberSaveable { mutableStateOf<ComposerSettingsPage?>(null) }
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        dragHandle = null,
    ) {
        ai.nuphos.android.ui.components.NuphosSheetPages(current) { showing ->
        if (showing != null) {
            // A page lays out and scrolls its own list, so it gets the sheet's bounded height.
            BackHandler { current = null }
            Column(Modifier.fillMaxWidth().padding(bottom = 24.dp)) { page(showing) { current = null } }
        } else {
            ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { NuphosSheetHeader(stringResource(R.string.composer_settings), onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), closeContentDescription = stringResource(R.string.shell_close)) }) {
Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(top = 8.dp, bottom = 24.dp)) {
                
                Column(
                    Modifier.padding(horizontal = 16.dp).fillMaxWidth()
                        .background(NuphosTheme.colors.raised, RoundedCornerShape(20.dp)),
                ) { rows { current = it } }
            }
}
        }
        }
    }
}
