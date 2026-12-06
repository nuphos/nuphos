package ai.nuphos.android.ui.profile

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource

// Each icon is a launcher activity-alias `.Icon<id>` in the manifest; the art comes from
// apps/desktop/scripts/render-app-icons.mjs. B2 is the default; A is the original mark.
private val APP_ICONS = listOf(
    "A" to listOf(R.drawable.ic_launcher_background, R.drawable.ic_launcher_foreground),
    "B1" to listOf(R.drawable.app_icon_b1), "B2" to listOf(R.drawable.app_icon_b2), "B3" to listOf(R.drawable.app_icon_b3),
    "C1" to listOf(R.drawable.app_icon_c1), "C2" to listOf(R.drawable.app_icon_c2), "C3" to listOf(R.drawable.app_icon_c3),
    "D1" to listOf(R.drawable.app_icon_d1), "D2" to listOf(R.drawable.app_icon_d2), "D3" to listOf(R.drawable.app_icon_d3),
    "E1" to listOf(R.drawable.app_icon_e1), "E2" to listOf(R.drawable.app_icon_e2), "E3" to listOf(R.drawable.app_icon_e3),
    "F1" to listOf(R.drawable.app_icon_f1), "F2" to listOf(R.drawable.app_icon_f2), "F3" to listOf(R.drawable.app_icon_f3),
)
private val NAMES = listOf(R.string.profile_app_icon_napoleon, R.string.profile_app_icon_pearl_earring, R.string.profile_app_icon_van_gogh,
    R.string.profile_app_icon_the_scream, R.string.profile_app_icon_son_of_man)
private val LAYOUTS = listOf(R.string.profile_app_icon_layout_classic, R.string.profile_app_icon_layout_bleed, R.string.profile_app_icon_layout_peek)

@Composable
private fun iconName(id: String) =
    if (id == "A") "Nuphos" else "${stringResource(NAMES["BCDEF".indexOf(id[0])])}, ${stringResource(LAYOUTS[id[1].digitToInt() - 1])}"

private fun alias(context: Context, id: String) = ComponentName(context, "ai.nuphos.android.Icon$id")

private fun currentAppIcon(context: Context): String = APP_ICONS.map { it.first }.firstOrNull {
    context.packageManager.getComponentEnabledSetting(alias(context, it)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
} ?: "B2"

private fun setAppIcon(context: Context, id: String) {
    // Enable the new entry first so the launcher never has none.
    for ((other) in APP_ICONS.sortedBy { it.first != id }) {
        val state = if (other == id) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        context.packageManager.setComponentEnabledSetting(alias(context, other), state, PackageManager.DONT_KILL_APP)
    }
}

/** The app's current launcher icon, unclipped: [modifier] gives its size and shape. As iOS `AppIconImage`. */
@Composable
internal fun CurrentAppIcon(modifier: Modifier) {
    val context = LocalContext.current
    val layers = remember(context) { APP_ICONS.first { it.first == currentAppIcon(context) }.second }
    Box(modifier) {
        // Adaptive layers are 108 dp; the launcher shows the middle 72.
        for (layer in layers) Image(painterResource(layer), null, Modifier.fillMaxSize().graphicsLayer(scaleX = 1.5f, scaleY = 1.5f))
    }
}

/** As iOS `AppIconPicker`: its own page with an adaptive grid (min 64, spacing 16, 14 radius, 2.5 selection ring). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppIconSheet(onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        dragHandle = null, containerColor = MaterialTheme.colorScheme.background) {
        Box(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
            IconButton(onClick = onDismiss, modifier = Modifier.align(Alignment.CenterStart)) {
                Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.done))
            }
            Text(stringResource(R.string.profile_group_app_icon), style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.testTag("app-icon-title"))
        }
        AppIconPicker()
    }
}

@Composable
internal fun AppIconPicker() {
    val context = LocalContext.current
    var current by remember { mutableStateOf(currentAppIcon(context)) }
    LazyVerticalGrid(
        GridCells.Adaptive(64.dp),
        Modifier.fillMaxWidth().testTag("app-icon-grid"),
        contentPadding = PaddingValues(16.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        items(APP_ICONS, key = { it.first }) { (id, layers) ->
            val name = iconName(id)
            Box(
                Modifier
                    .size(64.dp)
                    .border(2.5.dp, if (current == id) MaterialTheme.colorScheme.primary else Color.Transparent, RoundedCornerShape(17.dp))
                    .padding(3.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .clickable(role = Role.RadioButton) {
                        current = id
                        setAppIcon(context, id)
                    }
                    .semantics {
                        contentDescription = name
                        selected = current == id
                    },
            ) {
                // Adaptive layers are 108 dp; the launcher shows the middle 72.
                for (layer in layers) {
                    Image(painterResource(layer), null, Modifier.fillMaxSize().graphicsLayer(scaleX = 1.5f, scaleY = 1.5f))
                }
            }
        }
    }
}
