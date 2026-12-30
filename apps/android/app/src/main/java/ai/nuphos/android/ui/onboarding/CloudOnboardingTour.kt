package ai.nuphos.android.ui.onboarding

import ai.nuphos.android.ui.components.NuphosFilledButton
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.EaseInOut
import androidx.compose.animation.core.EaseOut
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import ai.nuphos.android.R
import ai.nuphos.android.data.OnboardingBotChat
import ai.nuphos.android.session.OnboardingEvents
import ai.nuphos.android.session.OnboardingEvents.Step
import ai.nuphos.android.session.TourToolPicks
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/**
 * What a new Nuphos Cloud account sees after agreeing to AI data sharing, as iOS
 * `CloudOnboardingTour`: Bots and Tasks, the computer they work on, the tools they should reach,
 * then notifications, then claiming the free computer and naming the first Bot ([ClaimPage]). Each
 * page plays every time it is shown, coming back to it included, and its button appears when it
 * finishes. System back returns to the previous page; on the first page it leaves the app as usual,
 * and the tour opens again on the next launch, since only finishing it settles the account. Once the
 * computer is claimed there is no going back: the back button goes, and system back does nothing
 * (iOS hides its back button, which also ends the swipe back).
 *
 * [token] is the signed-in session's; without one the claim page stays a preview. [onOpenBot] receives
 * the first Bot's chat once it is set up. [resuming]: opens at the free computer, already claimed,
 * since the last run stopped before the first Bot. [onClaim]: the claim is starting, which makes the
 * account's team. [events] records how far the account gets; a preview has none.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CloudOnboardingTour(
    more: @Composable () -> Unit,
    onFinish: () -> Unit,
    modifier: Modifier = Modifier,
    startPage: Int = 0,
    token: String? = null,
    onOpenBot: (OnboardingBotChat) -> Unit = {},
    resuming: Boolean = false,
    onClaim: () -> Unit = {},
    events: OnboardingEvents? = null,
) {
    val context = LocalContext.current
    // The pages pushed after the first, as iOS's navigation path.
    var path by rememberSaveable { mutableStateOf((1..(if (resuming) LAST_PAGE else min(startPage, LAST_PAGE))).toList()) }
    // The tools page's picks (TourToolPicks), as iOS `onboarding.toolPicks`: a new run of the tour starts with none, a resumed one keeps its picks.
    var toolPicks by rememberSaveable { mutableStateOf(if (resuming) TourToolPicks.saved(context) else "") }
    // As iOS's `claimed`: once the computer is claimed, the tour is the claim page alone.
    var claimed by rememberSaveable { mutableStateOf(resuming) }
    val animate = !rememberReduceMotion()
    val current = path.lastOrNull() ?: 0
    BackHandler(enabled = path.isNotEmpty() && !claimed) { path = path.dropLast(1) }
    // After the claim, back stays on the page instead of leaving the app mid-setup.
    BackHandler(enabled = claimed) {}
    val canvas = MaterialTheme.colorScheme.background
    Column(modifier.fillMaxSize().background(canvas).testTag("onboarding.tour")) {
        ai.nuphos.android.ui.components.NuphosTopBar(
            background = canvas,
            navigation = {
                if (current > 0 && !claimed) ai.nuphos.android.ui.components.NuphosBackButton(onClick = { path = path.dropLast(1) }, contentDescription = stringResource(R.string.chat_back),
                    modifier = Modifier.testTag("onboarding.back"))
            },
            actions = { more() },
        ) {}
        AnimatedContent(
            targetState = current,
            transitionSpec = {
                if (targetState > initialState) (slideInHorizontally { it } + fadeIn()) togetherWith (slideOutHorizontally { -it / 3 } + fadeOut())
                else (slideInHorizontally { -it / 3 } + fadeIn()) togetherWith (slideOutHorizontally { it } + fadeOut())
            },
            // Not the keyboard: a page that has a field makes room for it itself.
            modifier = Modifier.weight(1f).windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout)
                .only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)),
            label = "tour",
        ) { page ->
            // Composed anew each time it is shown, so coming back to a page plays it again.
            LaunchedEffect(events) { events?.viewed(TOUR_STEPS[page]) }
            Box(Modifier.fillMaxSize().testTag("onboarding.page.$page")) {
                when (page) {
                    0 -> AppDemoPage(animate, next = { events?.completed(Step.Bots); path = path + 1 })
                    1 -> ComputerPage(animate, next = { events?.completed(Step.Computer); path = path + 2 })
                    2 -> ToolsPage(animate, toolPicks, onPicks = { toolPicks = it }, next = {
                        if (TourToolPicks.keys(toolPicks).isEmpty()) events?.skipped(Step.Tools) else events?.completed(Step.Tools)
                        path = path + 3
                    })
                    3 -> NotificationsPage(animate, next = { events?.completed(Step.Notifications); path = path + 4 },
                        later = { events?.skipped(Step.Notifications); path = path + 4 })
                    else -> ClaimPage(animate, token, toolPicks, startClaimed = claimed,
                        onClaimed = {
                            claimed = true
                            if (token != null) { TourToolPicks.save(context, toolPicks); onClaim() }
                        },
                        skip = onFinish, onFinish = onFinish, onOpenBot = onOpenBot, events = events)
                }
            }
        }
    }
}

/** The index of the last page this build has. */
internal const val LAST_PAGE = 4

/** What each page is called in [OnboardingEvents]. The claim page goes on to the two steps after its own. */
private val TOUR_STEPS = listOf(Step.Bots, Step.Computer, Step.Tools, Step.Notifications, Step.Claim)

// MARK: - Shared pieces

/** The pages with dots: the app, the computer, tools and notifications. Claiming has none. */
internal const val TOUR_PAGES = 4

/** Whether the system asks for no animation (animator duration scale 0), as iOS Reduce Motion. */
@Composable
internal fun rememberReduceMotion(): Boolean {
    val resolver = LocalContext.current.contentResolver
    return remember(resolver) { Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}

/**
 * A SwiftUI animation in Compose. `spring(response:dampingFraction:)` is a spring of mass 1 and
 * stiffness (2π / response)²; SwiftUI's curves are the same cubic Béziers as Compose's.
 */
internal sealed interface TourMotion {
    fun <T> spec(): FiniteAnimationSpec<T>

    data class Spring(val response: Double, val dampingFraction: Double) : TourMotion {
        val stiffness: Float get() = (2 * PI / response).pow(2).toFloat()
        override fun <T> spec(): FiniteAnimationSpec<T> = spring(dampingRatio = dampingFraction.toFloat(), stiffness = stiffness)
    }

    data class Timing(val seconds: Double, val easing: Easing) : TourMotion {
        override fun <T> spec(): FiniteAnimationSpec<T> = tween((seconds * 1000).roundToInt(), easing = easing)
    }

    /** `withAnimation(nil)`, or no motion at all. */
    data object None : TourMotion {
        override fun <T> spec(): FiniteAnimationSpec<T> = snap()
    }

    companion object {
        /** SwiftUI `.easeOut(duration:)`: cubic-bezier(0, 0, 0.58, 1). */
        fun easeOut(seconds: Double) = Timing(seconds, EaseOut)
        /** SwiftUI `.easeInOut(duration:)`: cubic-bezier(0.42, 0, 0.58, 1). */
        fun easeInOut(seconds: Double) = Timing(seconds, EaseInOut)
        /** SwiftUI `.snappy`: a spring of duration 0.5 s and bounce 0.15, so damping 0.85. */
        val Snappy = Spring(0.5, 0.85)
    }
}

/** One step of a page's play: wait [delay] seconds, then make [change] with [motion] (none when null). */
internal class TourStep(val delay: Double, val motion: TourMotion?, val change: () -> Unit)

/**
 * Plays [steps] in order, then reveals the page's button, as iOS `play`. Without motion it jumps to
 * the end. [stopped] ends the play early, when the user takes over. [motion] receives the animation
 * each change is made with, before the change.
 */
internal suspend fun play(
    animate: Boolean, steps: List<TourStep>, motion: (TourMotion) -> Unit,
    stopped: () -> Boolean = { false }, finish: () -> Unit,
) {
    if (!animate) {
        motion(TourMotion.None)
        steps.forEach { it.change() }
        finish()
        return
    }
    for (step in steps) {
        delay((step.delay * 1000).roundToLong())
        if (stopped()) return
        motion(step.motion ?: TourMotion.None)
        step.change()
    }
    delay(200)
    if (stopped()) return
    motion(TourMotion.easeOut(0.35))
    finish()
}

/** iOS `Theme` colors, as the app's scheme holds them. */
internal object TourColors {
    val heading: Color @Composable get() = MaterialTheme.colorScheme.primary
    val body: Color @Composable get() = MaterialTheme.colorScheme.secondary
    val muted: Color @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant
    val canvas: Color @Composable get() = MaterialTheme.colorScheme.background
    val surface: Color @Composable get() = MaterialTheme.colorScheme.surface
    /** iOS `Theme.sunken`. */
    val sunken: Color @Composable get() = MaterialTheme.colorScheme.primaryContainer
    /** iOS `Theme.attention`, which the app's scheme does not hold. */
    val attention: Color @Composable get() =
        if (MaterialTheme.colorScheme.background.luminance() < 0.5f) Color(0xFFF47A3F) else Color(0xFFB83A0A)
}

@Composable
internal fun TourHeader(title: String, detail: String, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, color = TourColors.heading, fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
        Text(detail, color = TourColors.body, fontSize = 15.sp, lineHeight = 20.sp, textAlign = TextAlign.Center)
    }
}

@Composable
internal fun PageDots(current: Int) {
    Row(Modifier.clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        repeat(TOUR_PAGES) { index ->
            Box(Modifier.size(width = if (index == current) 14.dp else 6.dp, height = 6.dp).clip(RoundedCornerShape(3.dp))
                .background(if (index == current) TourColors.heading else TourColors.muted.copy(alpha = 0.3f)))
        }
    }
}

/** Fades in and rises when the page has played; until then it can be neither seen nor tapped. */
@Composable
internal fun Reveal(shown: Boolean, motion: TourMotion, content: @Composable () -> Unit) {
    val progress by animateFloatAsState(if (shown) 1f else 0f, motion.spec(), label = "reveal")
    val rise = with(LocalDensity.current) { 10.dp.toPx() }
    val hidden = if (shown) Modifier else Modifier.clearAndSetSemantics {}.pointerInput(Unit) {
        awaitPointerEventScope { while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() } }
    }
    Box(Modifier.graphicsLayer { alpha = progress; translationY = (1 - progress) * rise }.then(hidden)) { content() }
}

/**
 * Shows the art at its natural size, scaled down only when the room is too small for it. The art
 * may reach past the page's side margins ([edge]), as on iOS, but never past the screen.
 */
@Composable
internal fun FitArt(modifier: Modifier, edge: Dp, art: @Composable () -> Unit) {
    Layout(content = art, modifier = modifier) { measurables, constraints ->
        val placeable = measurables.single().measure(Constraints())
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val scale = if (placeable.height == 0 || placeable.width == 0) 1f
            else minOf(1f, height.toFloat() / placeable.height, (width + 2 * edge.toPx()) / placeable.width)
        layout(width, height) {
            placeable.placeWithLayer((width - placeable.width) / 2, (height - placeable.height) / 2) {
                scaleX = scale
                scaleY = scale
            }
        }
    }
}

/** A screen with its status bar at the side (a folding phone's cover) has no room above a page's title. */
@Composable
internal fun rememberSideStatusBar(): Boolean = WindowInsets.statusBars.getTop(LocalDensity.current) == 0

/** Title and detail, the art, then the button that fades in when the page has played. */
@Composable
internal fun TourLayout(
    title: String,
    detail: String,
    dots: Int?,
    revealed: Boolean,
    motion: TourMotion,
    art: @Composable () -> Unit,
    actions: @Composable () -> Unit,
) {
    val sideStatusBar = rememberSideStatusBar()
    val footer = @Composable {
        Column(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            if (dots != null) PageDots(dots)
            Reveal(revealed, motion, actions)
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        // Too short for a page stacked top to bottom (a phone on its side): the copy sits beside the art.
        if (maxWidth > maxHeight) {
            val copyWidth = minOf(340.dp, (minOf(maxWidth, 900.dp) - 48.dp - 32.dp) / 2)
            Row(Modifier.widthIn(max = 900.dp).fillMaxWidth().padding(horizontal = 24.dp), horizontalArrangement = Arrangement.spacedBy(32.dp)) {
                Column(Modifier.width(copyWidth).fillMaxHeight()) {
                    Spacer(Modifier.heightIn(min = 12.dp).weight(1f))
                    TourHeader(title, detail)
                    Spacer(Modifier.heightIn(min = 16.dp).weight(1f))
                    footer()
                }
                FitArt(Modifier.weight(1f).fillMaxHeight().padding(vertical = 12.dp), edge = 0.dp, art = art)
            }
        } else {
            Column(Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(horizontal = 24.dp)) {
                TourHeader(title, detail, Modifier.padding(top = if (sideStatusBar) 40.dp else 12.dp))
                // Drawn above the dots: art may reach past its own space, as the Dock does.
                FitArt(Modifier.weight(1f).fillMaxWidth().padding(vertical = 16.dp).zIndex(1f), edge = 24.dp, art = art)
                footer()
            }
        }
    }
}

@Composable
internal fun PrimaryButton(title: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    NuphosFilledButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().heightIn(min = 48.dp),
        shape = RoundedCornerShape(10.dp),
        colors = ButtonDefaults.buttonColors(containerColor = TourColors.heading, contentColor = TourColors.surface,
            disabledContainerColor = TourColors.sunken, disabledContentColor = TourColors.muted),
    ) { Text(title, fontSize = 16.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center) }
}
