package ai.nuphos.android.ui.login

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import androidx.compose.foundation.clickable
import androidx.compose.ui.draw.clip
import android.app.LocaleManager
import android.os.LocaleList
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageShader
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import ai.nuphos.android.R
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.OnboardingLanguage
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.MobileOnboardingSwitch
import ai.nuphos.android.session.SignedOutGate
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.NuphosMenu
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.ui.onboarding.rememberReduceMotion
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Signed out: on a server that onboards (Nuphos Cloud) the welcome comes first, for the first sign-in,
 * after signing out and when adding an account, then the sign-in form. A self-hosted server opens the
 * form directly ([SignedOutGate]). As iOS `SignedOutEntry`.
 */
@Composable
fun SignedOutEntry() {
    val auth = LocalAuthSession.current
    var signingIn by rememberSaveable { mutableStateOf(false) }
    var showServer by remember { mutableStateOf(false) }
    val failed = (auth.state as? AuthSession.State.SignedOut)?.error != null
    val screen = if (!MobileOnboardingSwitch.enabled) SignedOutGate.Screen.SignIn(backToWelcome = false) else SignedOutGate.screen(
        onCloud = BackendOrigin.isCloud(auth.serverOrigin), anyServer = MobileOnboardingSwitch.anyServer,
        signingIn = signingIn || auth.state is AuthSession.State.SigningIn, failed = failed, addingAccount = auth.addingFrom != null)
    AnimatedContent(screen, transitionSpec = { fadeIn(tween(350)) togetherWith fadeOut(tween(350)) }, label = "signed-out") { current ->
        when (current) {
            is SignedOutGate.Screen.Welcome -> OnboardingWelcome(
                onSignIn = { signingIn = true },
                onUseOwnServer = { showServer = true },
                onBack = if (current.backToAccount) auth::cancelAddAccount else null,
            )
            is SignedOutGate.Screen.SignIn -> {
                // The form came after the welcome: Back returns to it.
                val backToWelcome = { auth.dismissSignInError(); signingIn = false }
                if (current.backToWelcome) BackHandler(onBack = backToWelcome)
                LoginScreen(onBack = if (current.backToWelcome) backToWelcome else null)
            }
        }
    }
    if (showServer) ServerSettings(auth.serverOrigin, auth::selectServer, onDismiss = { showServer = false })
}

private val Mist = Color(242 / 255f, 236 / 255f, 230 / 255f)
private val Ink = Color(0.16f, 0.13f, 0.11f)

/**
 * Full-bleed welcome: the website's shared-work table, an endless straight table along which the Bots
 * slide past slowly while the sea behind them drifts at a slower pace. As iOS `OnboardingWelcome`.
 */
@Composable
internal fun OnboardingWelcome(onSignIn: () -> Unit, onUseOwnServer: () -> Unit, onBack: (() -> Unit)?, modifier: Modifier = Modifier) {
    val reduceMotion = rememberReduceMotion()
    val insets = WindowInsets.systemBars.asPaddingValues()
    val direction = LocalLayoutDirection.current
    val top = insets.calculateTopPadding()
    val bottom = insets.calculateBottomPadding()
    val start = insets.calculateLeftPadding(direction)
    val end = insets.calculateRightPadding(direction)
    BoxWithConstraints(modifier.fillMaxSize().background(Mist)) {
        val wide = maxWidth > maxHeight
        val fullWidth = maxWidth
        val safeHeight = maxHeight - top - bottom
        // A phone on its side has no height for the art above the copy, so they sit side by side.
        if (wide && safeHeight < 500.dp) {
            Row(Modifier.fillMaxSize()) {
                Box(Modifier.width(fullWidth * 0.52f).fillMaxHeight()) {
                    OnboardingLongTable(reduceMotion, Modifier.fillMaxSize())
                    // Dissolve the art into the page beside it.
                    Box(Modifier.align(Alignment.CenterEnd).width(40.dp).fillMaxHeight()
                        .background(Brush.horizontalGradient(listOf(Mist.copy(alpha = 0f), Mist))))
                }
                Column(Modifier.weight(1f).fillMaxHeight().padding(start = 28.dp, end = 28.dp + end, top = top, bottom = bottom),
                    verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                    Column(Modifier.widthIn(max = 420.dp)) { Copy(); Actions(onSignIn, onUseOwnServer) }
                }
            }
        } else {
            // A wide screen (a folding phone open, or a tablet on its side) leaves more room for the copy.
            val share = if (wide) (if (safeHeight < 600.dp) 0.46f else 0.58f) else 0.70f
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                // The art takes its share, or less when large text on a short screen needs the room, so
                // the tagline never lands on its fade. It runs edge to edge, under the status bar too.
                Box(Modifier.fillMaxWidth().weight(1f)) {
                    OnboardingLongTable(reduceMotion, Modifier.fillMaxWidth().height(safeHeight * share + top))
                }
                Column(Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(start = 28.dp, end = 28.dp, bottom = 8.dp + bottom)) {
                    Copy(); Actions(onSignIn, onUseOwnServer)
                }
            }
        }
        Row(Modifier.align(Alignment.TopStart).fillMaxWidth().padding(top = top + 8.dp, start = 24.dp + start, end = 24.dp + end),
            verticalAlignment = Alignment.CenterVertically) {
            if (onBack != null) ai.nuphos.android.ui.components.NuphosBackButton(onClick = onBack, contentDescription = stringResource(R.string.chats_back))
            Spacer(Modifier.weight(1f))
            LanguageMenu()
        }
    }
}

@Composable
private fun Copy() {
    Column(Modifier.fillMaxWidth().padding(bottom = 32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Image(painterResource(R.drawable.welcome_logo), contentDescription = stringResource(R.string.app_name),
            contentScale = ContentScale.Fit, modifier = Modifier.height(40.dp))
        Text(stringResource(R.string.welcome_tagline), fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic, fontSize = 17.sp,
            color = Ink.copy(alpha = 0.68f), textAlign = TextAlign.Center)
    }
}

@Composable
private fun Actions(onSignIn: () -> Unit, onUseOwnServer: () -> Unit) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        // The page's fixed ink and paper, as the art stays light in dark mode.
        NuphosFilledButton(onClick = onSignIn, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Ink, contentColor = Mist)) {
            Text(stringResource(R.string.welcome_sign_in), fontSize = 16.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
        }
        NuphosTextButton(onClick = onUseOwnServer, modifier = Modifier.heightIn(min = 44.dp)) {
            Text(stringResource(R.string.welcome_own_server), fontSize = 14.sp, fontWeight = FontWeight.Medium, color = Ink.copy(alpha = 0.7f))
        }
    }
}

/** The nine languages the app ships, as iOS `OnboardingLanguage.options`, with the tag Android applies. */
private val languages = listOf(
    Triple("en", "English", "en"), Triple("zh-Hant", "繁體中文", "zh-TW"), Triple("zh-Hans", "简体中文", "zh-CN"),
    Triple("ja", "日本語", "ja"), Triple("ko", "한국어", "ko"), Triple("th", "ไทย", "th"),
    Triple("id", "Bahasa Indonesia", "id"), Triple("es", "Español", "es"), Triple("fr", "Français", "fr"),
)

/** Picks the app's language before signing in; Android restarts the screen in it. */
@Composable
private fun LanguageMenu() {
    val context = LocalContext.current
    val current = OnboardingLanguage.code(LocalConfiguration.current.locales[0])
    val label = stringResource(R.string.welcome_language)
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surface)
                .clickable(role = Role.Button) { open = true }
                .heightIn(min = 44.dp).padding(horizontal = 14.dp).semantics(mergeDescendants = true) { contentDescription = label },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Outlined.Language, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurface)
            Spacer(Modifier.width(6.dp))
            Text(languages.first { it.first == current }.second, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
                color = MaterialTheme.colorScheme.onSurface)
        }
        NuphosMenu(open, onDismissRequest = { open = false }) {
            languages.forEach { (code, name, tag) ->
                NuphosMenuItem(
                    text = name,
                    selected = code == current,
                    onClick = {
                        open = false
                        context.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(tag)
                    },
                )
            }
        }
    }
}

private class Seat(val bitmap: ImageBitmap, /** Fraction of the height where the body (arms on the table) ends. */ val rest: Float)

/** The cast, in the order they sit; [rest] values as iOS `OnboardingLongTable.seats`. */
private val seatArt = listOf(
    R.drawable.welcome_bot_pair to 0.894f, R.drawable.welcome_bot_leo to 0.916f, R.drawable.welcome_bot_curly to 0.92f,
    R.drawable.welcome_bot_socrates to 0.823f, R.drawable.welcome_bot_frida to 0.915f, R.drawable.welcome_bot_duo to 0.915f,
)

/** Seconds for the whole cast to pass once. */
private const val PERIOD = 75.0

private class TableArt(val seats: List<Seat>, val sky: ImageBitmap, val sea: ImageBitmap, val face: ImageBitmap, val left: ImageBitmap, val right: ImageBitmap) {
    val seaBrush = ShaderBrush(ImageShader(sea, TileMode.Repeated, TileMode.Repeated))
    val faceBrush = ShaderBrush(ImageShader(face, TileMode.Repeated, TileMode.Repeated))
}

/**
 * An endless straight table from the website's shared-work art: the Bots slide past slowly while the
 * sea behind them drifts at a slower pace. Still when the system asks for no animation, and paused
 * while the app is not in the foreground.
 */
@Composable
private fun OnboardingLongTable(reduceMotion: Boolean, modifier: Modifier = Modifier) {
    val seats = seatArt.map { (id, rest) -> Seat(ImageBitmap.imageResource(id), rest) }
    val art = TableArt(seats, ImageBitmap.imageResource(R.drawable.welcome_sky), ImageBitmap.imageResource(R.drawable.welcome_sea),
        ImageBitmap.imageResource(R.drawable.welcome_face), ImageBitmap.imageResource(R.drawable.welcome_column_left),
        ImageBitmap.imageResource(R.drawable.welcome_column_right))
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var elapsed by remember { mutableDoubleStateOf(0.0) }
    LaunchedEffect(reduceMotion, lifecycle) {
        if (reduceMotion) { elapsed = 0.0; return@LaunchedEffect }
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            var last = withFrameNanos { it }
            while (true) {
                val now = withFrameNanos { it }
                elapsed += (now - last) / 1e9
                last = now
            }
        }
    }
    val description = stringResource(R.string.welcome_art)
    Box(modifier.clipToBounds().semantics { contentDescription = description; role = Role.Image }) {
        // The clock is read while drawing, so a frame redraws the art without recomposing it.
        Canvas(Modifier.fillMaxSize()) { drawLongTable(art, turn = 0.08 + elapsed / PERIOD, time = elapsed, reduceMotion = reduceMotion) }
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(56.dp).background(Brush.verticalGradient(listOf(Mist.copy(alpha = 0f), Mist))))
    }
}

private fun DrawScope.drawLongTable(art: TableArt, turn: Double, time: Double, reduceMotion: Boolean) {
    val d = density
    val width = size.width
    val height = size.height
    val tableTop = height * 0.855f
    // Sized by the width on a phone; a wide screen is limited by the height instead, so the Bots'
    // heads stay in the frame. Pixels per source pixel.
    val unit = min(width / d / 402f * 0.84f, tableTop / d * 0.72f / 317f) * d
    val surface = 34f * d
    val botHeight = 317f * unit

    // Cast laid end to end, looping forever.
    val widths = art.seats.map { it.bitmap.width * unit * 0.86f }
    val loop = widths.sum()
    val travel = (turn * loop).toFloat()

    // Sky, then the sea and balustrade band drifting at a quarter of the cast's pace.
    drawImage(art.sky, dstOffset = IntOffset((-width * 0.3f).roundToInt(), 0), dstSize = IntSize((width * 1.6f).roundToInt(), (height * 0.75f).roundToInt()),
        filterQuality = FilterQuality.Medium)
    val seaBottom = tableTop - botHeight * 0.36f
    val seaHeight = botHeight * 0.755f
    val seaTop = seaBottom - seaHeight
    layer(Rect(0f, seaTop, width, seaTop + seaHeight)) {
        drawTiled(art.seaBrush, Rect(0f, seaTop, width, seaTop + seaHeight), -travel * 0.25f, seaTop, seaHeight / art.sea.height)
        // Dissolve the band's upper sky into the painted sky above.
        fadeOut(Rect(0f, seaTop, width, seaTop + seaHeight * 0.45f))
    }
    // Stone balustrade below the sea, behind the Bots.
    val stone = Rect(0f, seaBottom - 2f * d, width, tableTop + 2f * d)
    drawTiled(art.faceBrush, stone, -travel * 0.25f, seaBottom, 0.9f * d)
    drawRect(Color.Black.copy(alpha = 0.08f), stone.topLeft, stone.size)

    // Columns framing the scene, as in the footer.
    val columnHeight = min(tableTop + 10f * d, width * 1.12f)
    val columnTop = tableTop + 10f * d - columnHeight
    for ((image, leading) in listOf(art.left to true, art.right to false)) {
        val w = image.width * columnHeight / image.height
        val rect = Rect(if (leading) -w * 0.18f else width - w * 0.82f, columnTop, 0f, columnTop + columnHeight).let { it.copy(right = it.left + w) }
        layer(rect) {
            drawImage(image, dstOffset = IntOffset(rect.left.roundToInt(), rect.top.roundToInt()), dstSize = IntSize(w.roundToInt(), columnHeight.roundToInt()),
                filterQuality = FilterQuality.Medium)
            fadeOut(Rect(rect.left, rect.top, rect.right, rect.top + 70f * d))
        }
    }

    // The Bots.
    var cursor = 0f
    art.seats.forEachIndexed { index, seat ->
        val slot = widths[index]
        var x = (cursor + slot / 2 - travel) % loop
        cursor += slot
        if (x < -loop / 2) x += loop
        if (x >= loop / 2) x -= loop
        x += width / 2
        val w = seat.bitmap.width * unit
        val h = seat.bitmap.height * unit
        if (x + w / 2 > -4f * d && x - w / 2 < width + 4f * d) {
            val bob = if (reduceMotion) 0f else (sin(time * 0.9 + index * 1.7) * 1.3).toFloat() * d
            val tilt = if (reduceMotion) 0f else (sin(time * 0.5 + index) * 0.7).toFloat()
            withTransform({ translate(x, tableTop + surface * 0.6f + bob); rotate(tilt, Offset.Zero) }) {
                drawImage(seat.bitmap, dstOffset = IntOffset((-w / 2).roundToInt(), (-h * seat.rest).roundToInt()),
                    dstSize = IntSize(w.roundToInt(), h.roundToInt()), filterQuality = FilterQuality.High)
            }
        }
    }

    // The table: a smooth pale stone top, then cut stone blocks on the front face.
    val faceTop = tableTop + surface
    val faceHeight = max(40f * d, height - faceTop)
    drawRect(Brush.verticalGradient(listOf(Color(0.93f, 0.88f, 0.81f), Color(0.97f, 0.94f, 0.89f)), startY = tableTop, endY = faceTop),
        Offset(0f, tableTop), Size(width, surface))
    drawTiled(art.faceBrush, Rect(0f, faceTop, width, faceTop + faceHeight), -travel, faceTop, faceHeight / art.face.height)
    // Rounded lip: a bright edge and a soft shadow just under it.
    drawRect(Color.White.copy(alpha = 0.55f), Offset(0f, faceTop - 1.5f * d), Size(width, 3f * d))
    drawRect(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.12f), Color.Black.copy(alpha = 0f)), startY = faceTop + 1.5f * d, endY = faceTop + 11.5f * d),
        Offset(0f, faceTop + 1.5f * d), Size(width, 10f * d))
}

/** Fills [rect] with an image tiled from ([originX], [originY]), each tile [scale] pixels per source pixel. */
private fun DrawScope.drawTiled(brush: ShaderBrush, rect: Rect, originX: Float, originY: Float, scale: Float) {
    withTransform({ translate(originX, originY); scale(scale, scale, Offset.Zero) }) {
        drawRect(brush, Offset((rect.left - originX) / scale, (rect.top - originY) / scale), Size(rect.width / scale, rect.height / scale))
    }
}

/** Draws into an offscreen layer, so that [fadeOut] erases only what this layer drew. */
private inline fun DrawScope.layer(bounds: Rect, draw: DrawScope.() -> Unit) {
    drawIntoCanvas { it.saveLayer(bounds, Paint()) }
    draw()
    drawIntoCanvas { it.restore() }
}

/** Erases the top of [area] downward to nothing: opaque at its top edge, clear at its bottom. */
private fun DrawScope.fadeOut(area: Rect) {
    drawRect(Brush.verticalGradient(listOf(Color.Black, Color.Black.copy(alpha = 0f)), startY = area.top, endY = area.bottom),
        area.topLeft, area.size, blendMode = BlendMode.DstOut)
}
