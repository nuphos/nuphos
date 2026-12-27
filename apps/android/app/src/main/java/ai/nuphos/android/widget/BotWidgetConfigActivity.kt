package ai.nuphos.android.widget

import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.ui.themedDarkMode
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.fillMaxWidth
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosCheckbox
import ai.nuphos.android.ui.components.NuphosScaffold
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** How many Bots the widget from [providerPackage] / [providerClass] takes; null when it isn't ours. */
internal fun pickLimit(ownPackage: String, providerPackage: String?, providerClass: String?): Int? = when {
    providerPackage != ownPackage -> null
    providerClass == BotWidgetReceiver::class.java.name -> 1
    providerClass == BotsWidgetReceiver::class.java.name -> 3
    else -> null
}

/**
 * Picks the Bots a widget shows, from the Bots the app last listed, as iOS's widget settings do.
 * Optional: a new widget shows Automatic without it, and leaving every Bot unchecked returns to
 * Automatic. The Bot widget takes one Bot, the Bots widget up to three in the order picked.
 */
class BotWidgetConfigActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val widgetId = intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            ?: AppWidgetManager.INVALID_APPWIDGET_ID
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) { finish(); return }
        // Exported for APPWIDGET_CONFIGURE, so any app can start it: only our two widgets get picks.
        val provider = AppWidgetManager.getInstance(this).getAppWidgetInfo(widgetId)?.provider
        val limit = pickLimit(packageName, provider?.packageName, provider?.className) ?: run { finish(); return }
        // Leaving without Done keeps the widget as it was, never removes it.
        setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))
        val snapshot = BotWidgetFiles.load(BotWidgets.file(this))
        val picked = BotWidgetPicks.get(this, widgetId)
        enableEdgeToEdge()
        setContent {
            NuphosTheme(darkTheme = themedDarkMode((application as NuphosApplication).themeMode)) {
                BotWidgetPicker(snapshot, picked, limit) { ids ->
                    BotWidgetPicks.set(this, widgetId, ids)
                    BotWidgets.changed(this)
                    finish()
                }
            }
        }
    }
}

@Composable
internal fun BotWidgetPicker(snapshot: BotWidgetSnapshot?, initial: List<String>, limit: Int, onDone: (List<String>) -> Unit) {
    var picked by remember { mutableStateOf(initial.take(limit)) }
    NuphosScaffold(topBar = {
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(if (limit > 1) R.string.widget_bots_name else R.string.widget_bot_name),
                Modifier.weight(1f), style = IosText.headline)
            NuphosTextButton({ onDone(picked) }, Modifier.testTag("widget-pick-done")) { Text(stringResource(R.string.done)) }
        }
    }) { padding ->
        LazyColumn(contentPadding = padding) {
            item {
                Text(stringResource(if (limit > 1) R.string.widget_bots_pick_hint else R.string.widget_bot_pick_hint),
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            when {
                snapshot == null -> item { Note(R.string.widget_sign_in) }
                snapshot.bots.isEmpty() -> item { Note(R.string.widget_no_bots) }
            }
            items(snapshot?.recent.orEmpty(), key = { it.id }) { bot ->
                val checked = bot.id in picked
                val enabled = checked || limit == 1 || picked.size < limit
                Row(Modifier.clickable(enabled) {
                        picked = when {
                            checked -> picked - bot.id
                            limit == 1 -> listOf(bot.id)
                            else -> picked + bot.id
                        }
                    }.padding(horizontal = 16.dp, vertical = 8.dp).testTag("widget-pick:${bot.id}"),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Face(bot)
                    Text(bot.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyLarge)
                    NuphosCheckbox(checked, onCheckedChange = null, enabled = enabled)
                }
            }
        }
    }
}

@Composable
private fun Note(text: Int) = Text(stringResource(text), Modifier.padding(16.dp), style = MaterialTheme.typography.titleSmall)

@Composable
private fun Face(bot: BotWidgetSnapshot.Bot) {
    val context = LocalContext.current
    val face by produceState<Bitmap?>(null, bot) { value = withContext(Dispatchers.Default) { WidgetFaces.face(context, bot) } }
    face?.let { Image(it.asImageBitmap(), null, Modifier.size(40.dp)) }
        ?: androidx.compose.foundation.layout.Spacer(Modifier.size(40.dp))
}
