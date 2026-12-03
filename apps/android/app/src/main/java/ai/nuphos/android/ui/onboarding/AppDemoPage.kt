package ai.nuphos.android.ui.onboarding

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.nuphos.android.R
import ai.nuphos.android.ui.components.BotFace
import ai.nuphos.android.ui.components.RuntimeMark

private enum class DemoTab { Bots, Tasks, Inbox }

private sealed interface DemoAvatar {
    data class Bot(val face: String) : DemoAvatar
    data object Channel : DemoAvatar
    data class Task(val runtime: String) : DemoAvatar
}

/** Names stay as written ([name]); everything else is localized ([title]). */
private class DemoRow(
    val avatar: DemoAvatar,
    @StringRes val detail: Int,
    val name: String? = null,
    @StringRes val title: Int? = null,
    @StringRes val badge: Int? = null,
    val running: Boolean = false,
    val time: String = "",
)

private val botRows = listOf(
    DemoRow(DemoAvatar.Bot("09-frida.svg"), R.string.onboarding_app_frida_detail, name = "Frida", time = "9:41"),
    DemoRow(DemoAvatar.Channel, R.string.onboarding_app_channel_detail, name = "launch-planning",
        badge = R.string.onboarding_app_badge_team, time = "9:30"),
    DemoRow(DemoAvatar.Bot("02-leonardo.svg"), R.string.onboarding_app_leonardo_detail, name = "Leonardo", time = "9:12"),
)

private val taskRows = listOf(
    DemoRow(DemoAvatar.Task("claude-code"), R.string.onboarding_app_task_standup_detail,
        title = R.string.onboarding_app_task_standup, time = "9:40"),
    DemoRow(DemoAvatar.Task("codex"), R.string.onboarding_app_task_review_detail,
        title = R.string.onboarding_app_task_review, running = true),
    DemoRow(DemoAvatar.Task("grok"), R.string.onboarding_app_task_inbox_detail,
        title = R.string.onboarding_app_task_inbox, running = true),
)

private val inboxRows = listOf(
    DemoRow(DemoAvatar.Bot("09-frida.svg"), R.string.onboarding_app_inbox_replies_detail,
        title = R.string.onboarding_app_inbox_replies, badge = R.string.onboarding_app_badge_reply, time = "9:41"),
    DemoRow(DemoAvatar.Bot("02-leonardo.svg"), R.string.onboarding_app_inbox_move_detail,
        title = R.string.onboarding_app_inbox_move, badge = R.string.onboarding_app_badge_reply, time = "9:12"),
)

/** The height a row slides in from: its own, as SwiftUI's `.move(edge: .bottom)` reads in the card. */
private val RowRise = 54.dp

/**
 * A small copy of the app's home: Bots (with a team's channel among them), Tasks and the Inbox, as
 * its own tab bar shows them. The tabs can be tapped, which ends the play. As iOS `AppDemoPage`.
 */
@Composable
internal fun AppDemoPage(animate: Boolean, next: () -> Unit) {
    var tab by remember { mutableStateOf(DemoTab.Bots) }
    var rows by remember { mutableIntStateOf(0) }
    var revealed by remember { mutableStateOf(false) }
    var tookOver by remember { mutableStateOf(false) }
    // The animation the latest change was made with, as SwiftUI's withAnimation around it.
    var motion by remember { mutableStateOf<TourMotion>(TourMotion.None) }

    LaunchedEffect(Unit) {
        val rowSpring = TourMotion.Spring(0.4, 0.85)
        val switchTab = TourMotion.easeOut(0.2)
        play(animate, listOf(
            TourStep(0.3, rowSpring) { rows = 1 },
            TourStep(0.2, rowSpring) { rows = 2 },
            TourStep(0.2, rowSpring) { rows = 3 },
            TourStep(1.0, switchTab) { tab = DemoTab.Tasks; rows = 0 },
            TourStep(0.15, rowSpring) { rows = 1 },
            TourStep(0.2, rowSpring) { rows = 2 },
            TourStep(0.2, rowSpring) { rows = 3 },
            TourStep(1.0, switchTab) { tab = DemoTab.Inbox; rows = 0 },
            TourStep(0.15, rowSpring) { rows = 1 },
            TourStep(0.2, rowSpring) { rows = 2 },
        ), motion = { motion = it }, stopped = { tookOver }) { revealed = true }
    }

    val rise = with(LocalDensity.current) { RowRise.roundToPx() }
    val pick: (DemoTab) -> Unit = { value ->
        tookOver = true
        motion = TourMotion.easeOut(0.25)
        tab = value
        rows = 3
        revealed = true
    }

    TourLayout(
        title = stringResource(R.string.onboarding_app_title),
        detail = stringResource(R.string.onboarding_app_detail),
        dots = 0,
        revealed = revealed,
        motion = motion,
        art = {
            val shape = RoundedCornerShape(24.dp)
            Column(
                Modifier.size(width = 310.dp, height = 270.dp)
                    .dropShadow(shape, Shadow(radius = 16.dp, color = Color.Black, offset = DpOffset(0.dp, 6.dp), alpha = 0.08f))
                    .clip(shape).background(TourColors.surface),
            ) {
                // Each tab's rows are new rows, so switching tabs never reuses one.
                AnimatedContent(
                    targetState = tab,
                    transitionSpec = {
                        EnterTransition.None togetherWith
                            (fadeOut(motion.spec()) + slideOutVertically(motion.spec()) { rise })
                    },
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentAlignment = Alignment.TopStart,
                    label = "demo-tab",
                ) { shown ->
                    val list = when (shown) {
                        DemoTab.Bots -> botRows
                        DemoTab.Tasks -> taskRows
                        DemoTab.Inbox -> inboxRows
                    }
                    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        list.forEachIndexed { index, row ->
                            val visible = remember { MutableTransitionState(false) }
                            // A leaving tab keeps its rows while it fades out.
                            if (shown == tab) visible.targetState = rows > index
                            AnimatedVisibility(
                                visibleState = visible,
                                enter = fadeIn(motion.spec()) + slideInVertically(motion.spec()) { rise },
                                exit = fadeOut(motion.spec()) + slideOutVertically(motion.spec()) { rise },
                            ) { DemoRowView(row) }
                        }
                    }
                }
                HorizontalDivider()
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                    TabButton(tab == DemoTab.Bots, R.string.onboarding_app_tab_bots, R.drawable.home_tab_bots) { pick(DemoTab.Bots) }
                    TabButton(tab == DemoTab.Tasks, R.string.onboarding_app_tab_tasks, R.drawable.home_tab_tasks) { pick(DemoTab.Tasks) }
                    TabButton(tab == DemoTab.Inbox, R.string.onboarding_app_tab_inbox, R.drawable.home_tab_inbox, count = 2) { pick(DemoTab.Inbox) }
                }
            }
        },
        actions = { PrimaryButton(stringResource(R.string.onboarding_continue), next, Modifier.testTag("onboarding.continue")) },
    )
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.TabButton(
    on: Boolean, @StringRes title: Int, @DrawableRes icon: Int, count: Int = 0, onClick: () -> Unit,
) {
    val tint = if (on) TourColors.heading else TourColors.muted
    Column(
        Modifier.weight(1f).selectable(selected = on, role = Role.Tab, onClick = onClick),
        verticalArrangement = Arrangement.spacedBy(3.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box {
            Icon(painterResource(icon), contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
            if (count > 0) {
                Box(
                    Modifier.align(Alignment.TopEnd).offset(x = 8.dp, y = (-5).dp)
                        .defaultMinSize(minWidth = 14.dp, minHeight = 14.dp)
                        .background(Color.Red, CircleShape),
                    contentAlignment = Alignment.Center,
                ) { Text("$count", color = Color.White, fontSize = 9.sp, lineHeight = 11.sp, fontWeight = FontWeight.Bold) }
            }
        }
        Text(stringResource(title), color = tint, fontSize = 10.sp, lineHeight = 12.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun DemoRowView(row: DemoRow) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(38.dp), contentAlignment = Alignment.Center) { DemoAvatarView(row.avatar) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // Title and badge take all the room the time leaves, as iOS: the title shrinks first.
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    if (row.avatar is DemoAvatar.Channel) {
                        Text("#", color = TourColors.muted, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.width(2.dp))
                    }
                    Text(row.name ?: stringResource(row.title!!), color = TourColors.heading, fontSize = 15.sp, lineHeight = 20.sp,
                        fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (row.badge != null) {
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(row.badge), color = TourColors.muted, fontSize = 11.sp, lineHeight = 13.sp, fontWeight = FontWeight.SemiBold,
                            maxLines = 1, modifier = Modifier.background(TourColors.canvas, CircleShape).padding(horizontal = 6.dp, vertical = 1.dp))
                    }
                }
                Spacer(Modifier.width(4.dp))
                if (row.running) CircularProgressIndicator(Modifier.size(12.dp), color = TourColors.muted, strokeWidth = 1.5.dp)
                else Text(row.time, color = TourColors.muted, fontSize = 11.sp, lineHeight = 13.sp)
            }
            Text(stringResource(row.detail), color = TourColors.muted, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun DemoAvatarView(avatar: DemoAvatar) {
    when (avatar) {
        is DemoAvatar.Bot -> BotFace(avatar.face, 38.dp)
        is DemoAvatar.Task -> Box(Modifier.size(38.dp).background(TourColors.canvas, CircleShape), contentAlignment = Alignment.Center) {
            RuntimeMark(avatar.runtime, size = 20.dp)
        }
        // Two teammates and a Bot, as a channel's members stack.
        DemoAvatar.Channel -> Box(Modifier.size(38.dp), contentAlignment = Alignment.Center) {
            Initial("A", Color(0xFFC9D7F2), Color(0xFF33456B), Modifier.offset(x = (-8).dp, y = (-7).dp))
            Initial("M", Color(0xFFF2D4C2), Color(0xFF6B3E28), Modifier.offset(x = 8.dp, y = (-7).dp))
            Box(Modifier.offset(y = 8.dp).size(28.dp).background(TourColors.surface, CircleShape), contentAlignment = Alignment.Center) {
                BotFace("02-leonardo.svg", 24.dp)
            }
        }
    }
}

@Composable
private fun Initial(letter: String, fill: Color, ink: Color, modifier: Modifier) {
    Box(modifier.size(24.dp).background(fill, CircleShape), contentAlignment = Alignment.Center) {
        Text(letter, color = ink, fontSize = 11.sp, lineHeight = 13.sp, fontWeight = FontWeight.Bold)
    }
}
