package ai.nuphos.android.widget

import android.content.Context
import androidx.core.content.edit
import androidx.glance.appwidget.updateAll
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.File

/**
 * The app's side of the Bot widgets (#5803): it publishes the Bots page, a push patches one Bot,
 * and sign-out clears it. Each change redraws every placed widget.
 */
object BotWidgets {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val changes = MutableStateFlow(0)

    /** Bumped on every change, so a widget already showing reads the snapshot again. */
    val revision: StateFlow<Int> get() = changes

    /** App-private and excluded from backups, as the Bots it names belong to the signed-in account. */
    fun file(context: Context) = File(context.noBackupFilesDir, "widgets/bots.json")

    /** The selected team's Bots, as its Bots page lists them, while [current] still holds. */
    fun publish(context: Context, bots: List<BotWidgetSnapshot.Bot>, current: () -> Boolean) {
        if (BotWidgetFiles.write(file(context), bots, current)) changed(context)
    }

    /** A push about [sessionId] in [teamId] with its post [text]; nothing when signed out. */
    fun received(context: Context, teamId: String, sessionId: String, text: String) {
        if (BotWidgetFiles.received(file(context), teamId, sessionId, text)) changed(context)
    }

    fun clear(context: Context) {
        BotWidgetFiles.clear(file(context))
        changed(context)
    }

    fun changed(context: Context) {
        val app = context.applicationContext
        changes.update { it + 1 }
        scope.launch {
            runCatching { BotWidget().updateAll(app) }
            runCatching { BotsWidget().updateAll(app) }
        }
    }
}

/**
 * The Bots picked for each placed widget, by [BotWidgetSnapshot.Bot.id]. None is Automatic. Kept
 * across sign-out as iOS keeps a widget's configuration; a pick another account doesn't have shows
 * Bot not found.
 */
object BotWidgetPicks {
    private fun prefs(context: Context) = context.getSharedPreferences("nuphos.widgets", Context.MODE_PRIVATE)

    fun get(context: Context, appWidgetId: Int): List<String> =
        prefs(context).getString("picks.$appWidgetId", null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty()

    fun set(context: Context, appWidgetId: Int, ids: List<String>) = prefs(context).edit {
        if (ids.isEmpty()) remove("picks.$appWidgetId") else putString("picks.$appWidgetId", ids.joinToString("\n"))
    }

    fun remove(context: Context, appWidgetIds: IntArray) = prefs(context).edit {
        appWidgetIds.forEach { remove("picks.$it") }
    }
}
