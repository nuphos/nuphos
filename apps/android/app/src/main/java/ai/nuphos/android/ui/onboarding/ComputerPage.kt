package ai.nuphos.android.ui.onboarding

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.zIndex
import ai.nuphos.android.R
import ai.nuphos.android.ui.components.BotFace
import java.text.BreakIterator
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class DockTab { Mail, Calendar }

/** The ends of [text]'s characters as a reader sees them, so typing never splits one (Thai marks, emoji). */
private fun characterEnds(text: String): List<Int> {
    val iterator = BreakIterator.getCharacterInstance().apply { setText(text) }
    return generateSequence { iterator.next().takeIf { it != BreakIterator.DONE } }.toList()
}

/**
 * A chat with a Bot whose Dock, its computer's tabs, slides up while it works: the same Work tools
 * sheet a conversation opens. The Dock button and its tabs can be tapped, which ends the play. As
 * iOS `ComputerPage`.
 */
@Composable
internal fun ComputerPage(animate: Boolean, next: () -> Unit) {
    var asked by remember { mutableStateOf(false) }
    var working by remember { mutableStateOf(false) }
    var dock by remember { mutableStateOf(false) }
    var tab by remember { mutableStateOf(DockTab.Mail) }
    var typed by remember { mutableIntStateOf(0) }
    var booked by remember { mutableStateOf(false) }
    var answered by remember { mutableStateOf(false) }
    var pulse by remember { mutableStateOf(false) }
    var revealed by remember { mutableStateOf(false) }
    var tookOver by remember { mutableStateOf(false) }
    var motion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    val scope = rememberCoroutineScope()

    val reply = stringResource(R.string.onboarding_computer_reply)
    val ends = remember(reply) { characterEnds(reply) }

    LaunchedEffect(Unit) {
        val bubble = TourMotion.Spring(0.35, 0.8)
        val steps = mutableListOf(
            TourStep(0.4, bubble) { asked = true },
            TourStep(0.6, TourMotion.easeOut(0.25)) { working = true },
            TourStep(0.5, TourMotion.easeInOut(0.3)) { pulse = true },
            TourStep(0.3, TourMotion.Snappy) { pulse = false; dock = true },
        )
        for (count in 5..ends.size step 5) steps += TourStep(0.06, null) { typed = count }
        steps += listOf(
            TourStep(0.1, null) { typed = ends.size },
            TourStep(0.6, TourMotion.easeInOut(0.2)) { tab = DockTab.Calendar },
            TourStep(0.4, TourMotion.Spring(0.45, 0.7)) { booked = true },
            TourStep(0.9, TourMotion.Snappy) { dock = false },
            TourStep(0.4, bubble) { answered = true },
        )
        play(animate, steps, motion = { motion = it }, stopped = { tookOver }) { revealed = true }
    }

    // The user's tap ends the play. The chat fills in only once the Dock is out of its way.
    fun takeOver(change: () -> Unit) {
        val first = !tookOver
        if (first) {
            tookOver = true
            motion = TourMotion.None
            typed = ends.size
            booked = true
        }
        change()
        if (!first) return
        scope.launch {
            if (dock) delay(450)
            motion = TourMotion.easeOut(0.3)
            asked = true; working = true; answered = true
            revealed = true
        }
    }

    TourLayout(
        title = stringResource(R.string.onboarding_computer_title),
        detail = stringResource(R.string.onboarding_computer_detail),
        dots = 1,
        revealed = revealed,
        motion = motion,
        art = {
            Box(Modifier.size(width = 340.dp, height = 330.dp), contentAlignment = Alignment.BottomCenter) {
                val shape = RoundedCornerShape(24.dp)
                Chat(
                    asked, working, answered, pulse, motion,
                    onWorkTools = { takeOver { motion = TourMotion.Snappy; dock = !dock } },
                    modifier = Modifier.size(width = 300.dp, height = 310.dp)
                        .dropShadow(shape, Shadow(radius = 16.dp, color = Color.Black, offset = DpOffset(0.dp, 6.dp), alpha = 0.08f))
                        .clip(shape).background(TourColors.surface),
                )
                // Larger than the chat, as the Dock is a computer of its own. Slides, never fades: a
                // see-through Dock would show the chat through it. Above the chat while it leaves too.
                val away = with(LocalDensity.current) { 1000.dp.roundToPx() }
                AnimatedVisibility(
                    visible = dock,
                    enter = slideInVertically(motion.spec()) { away },
                    exit = slideOutVertically(motion.spec()) { away },
                    modifier = Modifier.zIndex(1f).offset(y = 44.dp),
                ) {
                    DockSheet(
                        tab, motion, typed = reply.substring(0, if (typed == 0) 0 else ends[minOf(typed, ends.size) - 1]), booked = booked,
                        onClose = { takeOver { motion = TourMotion.Snappy; dock = false } },
                        onTab = { value -> takeOver { motion = TourMotion.easeInOut(0.2); tab = value } },
                        modifier = Modifier.size(width = 340.dp, height = 300.dp),
                    )
                }
            }
        },
        // The last page on Android until the tools, notifications and claim pages arrive: it ends the tour.
        actions = { PrimaryButton(stringResource(R.string.onboarding_next), next, Modifier.testTag("onboarding.next")) },
    )
}

@Composable
private fun Chat(
    asked: Boolean, working: Boolean, answered: Boolean, pulse: Boolean, motion: TourMotion,
    onWorkTools: () -> Unit, modifier: Modifier,
) {
    val ring by animateFloatAsState(if (pulse) 1f else 0f, motion.spec(), label = "pulse")
    val heading = TourColors.heading
    val workTools = stringResource(R.string.onboarding_computer_work_tools)
    Column(modifier.padding(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            BotFace("09-frida.svg", 28.dp)
            Spacer(Modifier.width(8.dp))
            Text("Frida", color = heading, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.weight(1f))
            Box(
                Modifier.size(32.dp).testTag("onboarding.workTools")
                    .drawBehind {
                        val width = 2.dp.toPx()
                        val radius = (size.minDimension - width) / 2 * (1 + 0.25f * ring)
                        drawCircle(heading.copy(alpha = 0.6f * ring), radius = radius, style = Stroke(width))
                    }
                    .clip(CircleShape).background(TourColors.canvas)
                    .clickable(role = Role.Button, onClick = onWorkTools)
                    .semantics { contentDescription = workTools },
                contentAlignment = Alignment.Center,
            ) { Icon(painterResource(R.drawable.dock_lucide_monitor), contentDescription = null, tint = heading, modifier = Modifier.size(16.dp)) }
        }
        Spacer(Modifier.height(10.dp))
        HorizontalDivider()
        Spacer(Modifier.height(10.dp))
        Spacer(Modifier.weight(1f))
        Bubble(asked, motion) {
            Box(Modifier.fillMaxWidth().padding(start = 40.dp), contentAlignment = Alignment.CenterEnd) {
                Text(stringResource(R.string.onboarding_computer_ask), color = TourColors.canvas, fontSize = 13.sp, lineHeight = 18.sp,
                    modifier = Modifier.background(heading, RoundedCornerShape(16.dp)).padding(horizontal = 12.dp, vertical = 8.dp))
            }
        }
        Bubble(working, motion) { BotLine(R.string.onboarding_computer_on_it) }
        Bubble(answered, motion) { BotLine(R.string.onboarding_computer_booked) }
        Box(
            Modifier.padding(top = 10.dp).fillMaxWidth().heightIn(min = 34.dp).background(TourColors.canvas, CircleShape).padding(horizontal = 12.dp),
            contentAlignment = Alignment.CenterStart,
        ) { Text(stringResource(R.string.onboarding_computer_message_frida), color = TourColors.muted, fontSize = 13.sp, lineHeight = 18.sp) }
    }
}

/** A message that rises in from below and pushes the ones above it up, as SwiftUI inserts it. */
@Composable
private fun Bubble(visible: Boolean, motion: TourMotion, content: @Composable () -> Unit) {
    AnimatedVisibility(
        visible = visible,
        enter = expandVertically(motion.spec(), expandFrom = Alignment.Bottom, clip = false) +
            slideInVertically(motion.spec()) { it } + fadeIn(motion.spec()),
        exit = shrinkVertically(motion.spec(), shrinkTowards = Alignment.Bottom, clip = false) + fadeOut(motion.spec()),
    ) { Box(Modifier.padding(top = 10.dp)) { content() } }
}

@Composable
private fun BotLine(@StringRes text: Int) {
    Box(Modifier.padding(end = 40.dp)) {
        Text(stringResource(text), color = TourColors.heading, fontSize = 13.sp, lineHeight = 18.sp,
            modifier = Modifier.background(TourColors.canvas, RoundedCornerShape(16.dp)).padding(horizontal = 12.dp, vertical = 8.dp))
    }
}

/** As the app's Dock panel draws it: a "Dock" header, the computer's tabs as chips, then the front tab. */
@Composable
private fun DockSheet(
    tab: DockTab, motion: TourMotion, typed: String, booked: Boolean,
    onClose: () -> Unit, onTab: (DockTab) -> Unit, modifier: Modifier,
) {
    val shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp)
    val close = stringResource(R.string.onboarding_computer_close)
    Column(
        modifier.dropShadow(shape, Shadow(radius = 12.dp, color = Color.Black, offset = DpOffset(0.dp, (-2).dp), alpha = 0.15f))
            .clip(shape).background(TourColors.surface).testTag("onboarding.dock"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.padding(top = 6.dp).size(width = 34.dp, height = 4.dp).background(TourColors.muted.copy(alpha = 0.35f), CircleShape))
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.onboarding_computer_dock), color = TourColors.heading, fontSize = 17.sp, lineHeight = 22.sp,
                fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Box(
                Modifier.size(40.dp).clip(CircleShape).background(TourColors.canvas)
                    .clickable(role = Role.Button, onClick = onClose).semantics { contentDescription = close }.testTag("onboarding.dockClose"),
                contentAlignment = Alignment.Center,
            ) { Icon(painterResource(R.drawable.dock_lucide_x), contentDescription = null, tint = TourColors.body, modifier = Modifier.size(16.dp)) }
        }
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Chip(tab == DockTab.Mail, R.string.onboarding_computer_mail_tab, motion) { onTab(DockTab.Mail) }
            Chip(tab == DockTab.Calendar, R.string.onboarding_computer_calendar, motion) { onTab(DockTab.Calendar) }
        }
        Desktop(tab, motion, typed, booked, Modifier.weight(1f).fillMaxWidth())
    }
}

@Composable
private fun RowScope.Chip(front: Boolean, @StringRes title: Int, motion: TourMotion, onClick: () -> Unit) {
    val ink by animateColorAsState(if (front) TourColors.heading else TourColors.body, motion.spec(), label = "chip-ink")
    val fill by animateColorAsState(if (front) TourColors.canvas else TourColors.canvas.copy(alpha = 0.5f), motion.spec(), label = "chip-fill")
    Row(
        Modifier.weight(1f, fill = false).height(28.dp).clip(CircleShape).background(fill)
            .selectable(selected = front, role = Role.Tab, onClick = onClick).padding(horizontal = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(R.drawable.dock_lucide_globe), contentDescription = null, tint = ink, modifier = Modifier.size(11.dp))
        Text(stringResource(title), color = ink, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

/** The Bot's computer: its desktop, with the front tab's window on top. Light, whatever the app's theme. */
@Composable
private fun Desktop(tab: DockTab, motion: TourMotion, typed: String, booked: Boolean, modifier: Modifier) {
    Box(
        modifier.clip(RoundedCornerShape(0.dp))
            .background(Brush.linearGradient(listOf(Color(0xFFF3D9B8), Color(0xFFC9B6E4), Color(0xFF9FB8E8)), Offset.Zero, Offset.Infinite)),
    ) {
        Window(R.string.onboarding_computer_calendar, tab == DockTab.Calendar, motion,
            Modifier.offset(x = 84.dp, y = 40.dp).size(width = 240.dp, height = 170.dp).zIndex(if (tab == DockTab.Calendar) 1f else 0f)) {
            CalendarPage(booked, motion)
        }
        Window(R.string.onboarding_computer_mail, tab == DockTab.Mail, motion,
            Modifier.offset(x = 14.dp, y = 14.dp).size(width = 236.dp, height = 160.dp).zIndex(if (tab == DockTab.Mail) 1f else 0f)) {
            MailPage(typed)
        }
    }
}

@Composable
private fun Window(@StringRes title: Int, front: Boolean, motion: TourMotion, modifier: Modifier, content: @Composable () -> Unit) {
    val f by animateFloatAsState(if (front) 1f else 0f, motion.spec(), label = "window-front")
    val shape = RoundedCornerShape(8.dp)
    Column(
        modifier.dropShadow(shape, Shadow(radius = lerp(4.dp, 10.dp, f), color = Color.Black,
            offset = DpOffset(0.dp, lerp(2.dp, 5.dp, f)), alpha = lerp(0.1f, 0.25f, f)))
            .clip(shape),
    ) {
        Row(Modifier.fillMaxWidth().height(22.dp).background(Color(0xFFECEAE6)).padding(horizontal = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            for (color in listOf(0xFFFF5F57, 0xFFFEBC2E, 0xFF28C840)) {
                Box(Modifier.size(7.dp).graphicsLayer { alpha = lerp(0.4f, 1f, f) }.background(Color(color), CircleShape))
            }
            Text(stringResource(title), color = Color.Black.copy(alpha = lerp(0.4f, 0.75f, f)), fontSize = 11.sp, lineHeight = 13.sp,
                fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, maxLines = 1, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(29.dp))
        }
        Box(Modifier.fillMaxSize().background(Color.White).padding(10.dp)) { content() }
    }
}

private val Ink = Color.Black

@Composable
private fun MailPage(typed: String) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.onboarding_computer_mail_subject), color = Ink, fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold)
        Text(stringResource(R.string.onboarding_computer_mail_to), color = Ink.copy(alpha = 0.45f), fontSize = 12.sp, lineHeight = 16.sp)
        HorizontalDivider(color = Ink.copy(alpha = 0.12f))
        Text(stringResource(R.string.onboarding_computer_mail_greeting), color = Ink, fontSize = 12.sp, lineHeight = 16.sp)
        Text(typed, color = Ink, fontSize = 12.sp, lineHeight = 16.sp)
    }
}

@Composable
private fun CalendarPage(booked: Boolean, motion: TourMotion) {
    val days = listOf(R.string.onboarding_computer_tue, R.string.onboarding_computer_wed, R.string.onboarding_computer_thu, R.string.onboarding_computer_fri)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        days.forEachIndexed { index, label ->
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(stringResource(label), color = Ink.copy(alpha = 0.45f), fontSize = 11.sp, lineHeight = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                Box(Modifier.fillMaxWidth().height(105.dp).background(Color(0xFFF4F2EF), RoundedCornerShape(4.dp))) {
                    if (index == 1) CalendarEvent(R.string.onboarding_computer_sam, Color(0xFFA7B4C8), Modifier.offset(y = 14.dp))
                    if (index == 2) BookedEvent(booked, motion)
                }
            }
        }
    }
}

@Composable
private fun BookedEvent(booked: Boolean, motion: TourMotion) {
    AnimatedVisibility(
        visible = booked,
        enter = slideInVertically(motion.spec()) { -it } + fadeIn(motion.spec()),
        exit = slideOutVertically(motion.spec()) { -it } + fadeOut(motion.spec()),
        modifier = Modifier.offset(y = 42.dp),
    ) { CalendarEvent(R.string.onboarding_computer_review, Color(0xFF5B7BD5), Modifier) }
}

@Composable
private fun CalendarEvent(@StringRes text: Int, color: Color, modifier: Modifier) {
    Box(
        modifier.fillMaxWidth().padding(horizontal = 2.dp).defaultMinSize(minHeight = 30.dp).background(color, RoundedCornerShape(4.dp)),
        contentAlignment = Alignment.Center,
    ) {
        Text(stringResource(text), color = Color.White, fontSize = 9.sp, lineHeight = 11.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
    }
}
