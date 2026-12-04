package ai.nuphos.android.widget

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.createBitmap
import androidx.core.net.toUri
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import ai.nuphos.android.MainActivity
import ai.nuphos.android.R
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.notifications.NotificationAvatars
import ai.nuphos.android.notifications.NotificationSender
import ai.nuphos.android.ui.theme.avatarBackground
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// Home screen widgets that show what the viewer's Bots just posted (#5803), as on iOS. They read
// only the snapshot, which the app and pushes keep current, and the picks for each widget.
// Only on the home screen: a post can hold customer data, so neither widget is offered on the
// lock screen or the hub, where iOS hides the post behind its status.

/** One Bot, Automatic or picked. */
class BotWidget : BotWidgetBase(medium = false)

/** Three Bots side by side, picked first, Automatic filling the rest. */
class BotsWidget : BotWidgetBase(medium = true)

class BotWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = BotWidget()
    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        BotWidgetPicks.remove(context, appWidgetIds)
    }
}

class BotsWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = BotsWidget()
    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        BotWidgetPicks.remove(context, appWidgetIds)
    }
}

/** An entry with its faces drawn, keyed by [BotWidgetSnapshot.Bot.id]. */
internal class Shown(val revision: Int, val entry: BotWidgetEntry, val faces: Map<String, Bitmap>)

abstract class BotWidgetBase(private val medium: Boolean) : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val widgetId = GlanceAppWidgetManager(context).getAppWidgetId(id)
        val first = withContext(Dispatchers.Default) { shown(context, widgetId) }
        provideContent {
            val revision by BotWidgets.revision.collectAsState()
            val current by produceState(first, revision) {
                if (revision != value.revision) value = withContext(Dispatchers.Default) { shown(context, widgetId) }
            }
            if (medium) Medium(current) else Small(current)
        }
    }

    private fun shown(context: Context, widgetId: Int): Shown {
        val revision = BotWidgets.revision.value
        val snapshot = BotWidgetFiles.load(BotWidgets.file(context))
        val picks = BotWidgetPicks.get(context, widgetId)
        val entry = if (medium) BotWidgetEntry.medium(snapshot, picks) else BotWidgetEntry.small(snapshot, picks.firstOrNull())
        val faces = when (entry) {
            is BotWidgetEntry.One -> mapOf(entry.bot.id to WidgetFaces.risen(context, entry.bot))
            is BotWidgetEntry.CaughtUp -> entry.bots.zip(CaughtUpSpots).associate { (bot, spot) ->
                bot.id to WidgetFaces.turned(context, bot, spot.third) }
            is BotWidgetEntry.Columns -> entry.bots.associate { it.id to WidgetFaces.face(context, it) }
            BotWidgetEntry.SignedOut -> mapOf(MARK to WidgetFaces.mark(context))
            else -> emptyMap()
        }
        return Shown(revision, entry, faces)
    }
}

/** A Bot's character on its tint, or its runtime's mark when faces are turned off in Appearance. */
internal object WidgetFaces {
    private const val SIZE = 192

    fun face(context: Context, bot: BotWidgetSnapshot.Bot): Bitmap {
        val enabled = context.getSharedPreferences("nuphos.appearance", Context.MODE_PRIVATE).getBoolean("botAvatars", true)
        val file = if (enabled) bot.avatar?.let(BotAvatars::named) ?: BotAvatars.file(bot.botId) else null
        return NotificationAvatars.bitmap(context, NotificationSender(bot.name, file, bot.runtime, bot.avatarBackground), badge = false)
            ?: createBitmap(SIZE, SIZE).also { disc ->
                Canvas(disc).drawOval(0f, 0f, SIZE.toFloat(), SIZE.toFloat(),
                    Paint(Paint.ANTI_ALIAS_FLAG).apply { color = avatarBackground(bot.avatarBackground).toArgb() })
            }
    }

    /** Small: the face rises from the bottom edge, a third of it below. */
    fun risen(context: Context, bot: BotWidgetSnapshot.Bot): Bitmap =
        face(context, bot).let { Bitmap.createBitmap(it, 0, 0, it.width, it.height * 2 / 3) }

    /** All caught up: a face tilted by [degrees]; it is round, so it keeps its square. */
    fun turned(context: Context, bot: BotWidgetSnapshot.Bot, degrees: Float): Bitmap {
        val face = face(context, bot)
        return createBitmap(face.width, face.height).also { out ->
            Canvas(out).drawBitmap(face, Matrix().apply { setRotate(degrees, face.width / 2f, face.height / 2f) },
                Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
        }
    }

    /**
     * Signed out: the app icon as a rounded square, as iOS draws its mark. The launcher icon is
     * adaptive and would take the device's mask, a circle on Pixel, so the art is cut here instead:
     * the middle of its full-bleed layer, with corners 10/44 of its side.
     */
    fun mark(context: Context): Bitmap {
        val art = android.graphics.BitmapFactory.decodeResource(context.resources, R.drawable.app_icon_b2)
        val side = (art.width * 0.58f).toInt()
        val from = android.graphics.Rect((art.width * 0.21f).toInt(), (art.height * 0.23f).toInt(), 0, 0)
            .apply { right = left + side; bottom = top + side }
        return createBitmap(SIZE, SIZE).also { out ->
            val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
            val radius = SIZE * 10f / 44f
            Canvas(out).apply {
                drawRoundRect(0f, 0f, SIZE.toFloat(), SIZE.toFloat(), radius, radius, paint)
                paint.xfermode = android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC_IN)
                drawBitmap(art, from, android.graphics.Rect(0, 0, SIZE, SIZE), paint)
            }
        }
    }
}

/** The key of the signed-out mark among [Shown.faces]. */
private const val MARK = "nuphos.mark"

/** Where All caught up scatters the most recent faces in its 170dp square: left, top and tilt. */
internal val CaughtUpSpots = listOf(Triple(22f, 30f, -8f), Triple(67f, 26f, 4f), Triple(112f, 34f, 10f),
    Triple(42f, 76f, 6f), Triple(92f, 74f, -6f))

internal object WidgetText {
    fun status(context: Context, bot: BotWidgetSnapshot.Bot): String = context.getString(when (bot.state) {
        BotWidgetSnapshot.State.Waiting -> R.string.pins_needs_input
        BotWidgetSnapshot.State.Running -> R.string.widget_working
        BotWidgetSnapshot.State.Unread -> R.string.widget_new_post
        BotWidgetSnapshot.State.Read -> R.string.widget_no_new_posts
    })

    /** A running Bot shows that it works rather than a post it may be replacing. */
    fun post(context: Context, bot: BotWidgetSnapshot.Bot): String =
        if (bot.state == BotWidgetSnapshot.State.Running) status(context, bot)
        else bot.lastMessage ?: context.getString(R.string.widget_no_posts_yet)

    /** What TalkBack reads. */
    fun label(context: Context, bot: BotWidgetSnapshot.Bot): String =
        listOfNotNull(bot.name, status(context, bot), bot.lastMessage).joinToString(", ")
}

/** The Bot's chat, through the same link a shared or notified chat opens. */
internal fun chatIntent(context: Context, bot: BotWidgetSnapshot.Bot) = Intent(Intent.ACTION_VIEW,
    ai.nuphos.android.session.ConversationLink(bot.teamId, bot.sessionId).url.toUri(), context, MainActivity::class.java)

private fun openChat(context: Context, bot: BotWidgetSnapshot.Bot): Action =
    androidx.glance.appwidget.action.actionStartActivity(chatIntent(context, bot))

// Text follows the system's dark theme as the backgrounds' colors_widget.xml do.
private val Heading = ColorProvider(day = Color(0xFF1C1A17), night = Color(0xFFF2F0EC))
private val Body = ColorProvider(day = Color(0xFF5C5852), night = Color(0xFFB8B4AD))
private val Muted = ColorProvider(day = Color(0xFF69645D), night = Color(0xFFA09C95))

private fun GlanceModifier.widget(@androidx.annotation.ColorRes color: Int) = fillMaxSize().appWidgetBackground()
    .cornerRadius(android.R.dimen.system_app_widget_background_radius).background(color)

@Composable
private fun Small(shown: Shown) {
    val context = LocalContext.current
    when (val entry = shown.entry) {
        is BotWidgetEntry.One -> {
            val bot = entry.bot
            Box(GlanceModifier.widget(R.color.widget_card).clickable(openChat(context, bot))
                .semantics { contentDescription = WidgetText.label(context, bot) },
                contentAlignment = Alignment.BottomCenter) {
                shown.faces[bot.id]?.let { Image(ImageProvider(it), null, GlanceModifier.width(120.dp).height(80.dp), ContentScale.FillBounds) }
                // Centered above the face when there is room. A short widget keeps the whole post
                // at the top over the face, as the bubble is measured before the spacers.
                Column(GlanceModifier.fillMaxSize().padding(start = 10.dp, end = 10.dp, top = 12.dp)) {
                    Spacer(GlanceModifier.defaultWeight())
                    Bubble(context, bot, lines = 4)
                    Spacer(GlanceModifier.defaultWeight())
                    Spacer(GlanceModifier.height(74.dp))
                }
            }
        }
        is BotWidgetEntry.CaughtUp -> Box(GlanceModifier.widget(R.color.widget_surface).clickable(actionStartActivity<MainActivity>()),
            contentAlignment = Alignment.Center) {
            Box(GlanceModifier.size(170.dp)) {
                entry.bots.zip(CaughtUpSpots).forEach { (bot, spot) ->
                    shown.faces[bot.id]?.let {
                        Box(GlanceModifier.padding(start = spot.first.dp, top = spot.second.dp)) {
                            Image(ImageProvider(it), null, GlanceModifier.size(36.dp))
                        }
                    }
                }
                Box(GlanceModifier.fillMaxWidth().padding(top = 136.dp), contentAlignment = Alignment.TopCenter) {
                    Text(context.getString(R.string.widget_caught_up), style = TextStyle(color = Muted, fontSize = 13.sp))
                }
            }
        }
        BotWidgetEntry.Missing -> EmptyCard(circles = 1, R.string.widget_bot_not_found, R.string.widget_pick_another)
        BotWidgetEntry.SignedOut -> SignedOut(shown, null)
        else -> EmptyCard(circles = 1, R.string.widget_no_bots, null)
    }
}

@Composable
private fun Medium(shown: Shown) {
    val context = LocalContext.current
    when (val entry = shown.entry) {
        is BotWidgetEntry.Columns -> Row(GlanceModifier.widget(R.color.widget_canvas).padding(horizontal = 8.dp, vertical = 10.dp)) {
            // Three equal slots, filled from the start, so one or two Bots keep their width.
            (0 until 3).forEach { index ->
                if (index > 0) Spacer(GlanceModifier.width(6.dp))
                val bot = entry.bots.getOrNull(index)
                Box(GlanceModifier.defaultWeight().fillMaxHeight().let { modifier ->
                    if (bot == null) modifier else modifier.clickable(openChat(context, bot))
                        .semantics { contentDescription = WidgetText.label(context, bot) }
                }, contentAlignment = Alignment.Center) {
                    if (bot != null) BotColumn(context, bot, shown.faces[bot.id])
                }
            }
        }
        BotWidgetEntry.SignedOut -> SignedOut(shown, R.string.widget_signed_out_message)
        else -> EmptyCard(circles = 3, R.string.widget_no_bots, R.string.widget_create_bot)
    }
}

/** Medium: one Bot per column, its post over its face, its name below. */
@Composable
private fun BotColumn(context: Context, bot: BotWidgetSnapshot.Bot, face: Bitmap?) {
    // One height for every column's bubble, face and name, so the centered faces share a row
    // whatever each post's length: room for a 3-line bubble over the face it overlaps.
    Box(GlanceModifier.fillMaxWidth().height(132.dp), contentAlignment = Alignment.BottomCenter) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(GlanceModifier.size(56.dp), contentAlignment = Alignment.BottomEnd) {
                face?.let { Image(ImageProvider(it), null, GlanceModifier.size(56.dp)) }
                when (bot.state) {
                    BotWidgetSnapshot.State.Waiting -> Image(ImageProvider(R.drawable.widget_dot_attention), null, GlanceModifier.size(10.dp))
                    BotWidgetSnapshot.State.Unread -> Image(ImageProvider(R.drawable.widget_dot_unread), null, GlanceModifier.size(10.dp))
                    else -> Unit
                }
            }
            Spacer(GlanceModifier.height(4.dp))
            Text(bot.name, style = TextStyle(color = Heading, fontSize = 15.sp, fontWeight = FontWeight.Medium), maxLines = 1)
        }
        // The bubble overlaps the face's top by 10dp, above the 56dp face, the gap and the name.
        Box(GlanceModifier.fillMaxWidth().padding(bottom = 70.dp), contentAlignment = Alignment.BottomCenter) {
            Bubble(context, bot, lines = 3)
        }
    }
}

/** The Bot's newest post in a bubble, a dot before it while a question waits. */
@Composable
private fun Bubble(context: Context, bot: BotWidgetSnapshot.Bot, lines: Int) {
    val color = when (bot.state) {
        BotWidgetSnapshot.State.Read -> Body
        BotWidgetSnapshot.State.Running -> Muted
        else -> Heading
    }
    Row(GlanceModifier.fillMaxWidth().cornerRadius(16.dp).background(R.color.widget_bubble)
        .padding(horizontal = 8.dp, vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalAlignment = Alignment.Top) {
        if (bot.state == BotWidgetSnapshot.State.Waiting) {
            Image(ImageProvider(R.drawable.widget_dot_waiting), null, GlanceModifier.size(6.dp))
            Spacer(GlanceModifier.width(4.dp))
        }
        Text(WidgetText.post(context, bot), style = TextStyle(color = color, fontSize = 13.5.sp, textAlign = TextAlign.Center),
            maxLines = lines)
    }
}

@Composable
private fun EmptyCard(circles: Int, title: Int, message: Int?) {
    val context = LocalContext.current
    val size: Dp = if (circles == 1) 56.dp else 40.dp
    Column(GlanceModifier.widget(R.color.widget_surface).padding(14.dp)
        .clickable(actionStartActivity<MainActivity>()),
        verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
        Row {
            repeat(circles) { index ->
                if (index > 0) Spacer(GlanceModifier.width(14.dp))
                Image(ImageProvider(R.drawable.widget_empty_face), null, GlanceModifier.size(size))
            }
        }
        Spacer(GlanceModifier.height(12.dp))
        Text(context.getString(title), style = TextStyle(color = Heading, fontSize = 15.sp, fontWeight = FontWeight.Medium,
            textAlign = TextAlign.Center))
        message?.let {
            Spacer(GlanceModifier.height(6.dp))
            Text(context.getString(it), style = TextStyle(color = Body, fontSize = 12.sp, textAlign = TextAlign.Center))
        }
    }
}

@Composable
private fun SignedOut(shown: Shown, message: Int?) {
    val context = LocalContext.current
    Column(GlanceModifier.widget(R.color.widget_surface).padding(14.dp)
        .clickable(actionStartActivity<MainActivity>()),
        verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
        shown.faces[MARK]?.let { Image(ImageProvider(it), null, GlanceModifier.size(44.dp)) }
        Spacer(GlanceModifier.height(8.dp))
        Text(context.getString(R.string.widget_sign_in), style = TextStyle(color = Heading, fontSize = 15.sp,
            fontWeight = FontWeight.Medium, textAlign = TextAlign.Center))
        message?.let {
            Spacer(GlanceModifier.height(8.dp))
            Text(context.getString(it), style = TextStyle(color = Body, fontSize = 12.sp, textAlign = TextAlign.Center))
        }
    }
}
