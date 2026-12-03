package ai.nuphos.android.ui.onboarding

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import ai.nuphos.android.MainActivity
import ai.nuphos.android.R
import ai.nuphos.android.session.TourNotificationAccess
import ai.nuphos.android.ui.components.BotFace
import ai.nuphos.android.ui.profile.CurrentAppIcon
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** iOS `Theme.success`. */
private val Success: Color @Composable get() =
    if (MaterialTheme.colorScheme.background.luminance() < 0.5f) Color(0xFF5FB57E) else Color(0xFF2B7346)

private fun readAccess(context: Context, activity: MainActivity?): TourNotificationAccess = TourNotificationAccess.of(
    granted = context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED,
    asked = activity?.notificationPermissionAsked == true,
)

/**
 * A Lock Screen that fills with a running task and two notifications, then a way to turn
 * notifications on. As iOS `NotificationsPage`: Turn On shows the system prompt, which Android, as
 * iOS, shows only once ([MainActivity.requestNotificationPermission]); allowing goes on, refusing
 * leaves Later and Open Settings. Coming back from settings shows what changed there.
 */
@Composable
internal fun NotificationsPage(animate: Boolean, next: () -> Unit) {
    val context = LocalContext.current
    val activity = LocalActivity.current as? MainActivity
    var running by remember { mutableStateOf(false) }
    var count by remember { mutableIntStateOf(0) }
    var revealed by remember { mutableStateOf(false) }
    var motion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    var access by remember { mutableStateOf(readAccess(context, activity)) }

    // Back from settings, or from the system prompt, show what changed.
    LifecycleResumeEffect(Unit) {
        access = readAccess(context, activity)
        onPauseOrDispose {}
    }

    LaunchedEffect(Unit) {
        play(animate, listOf(
            TourStep(0.6, TourMotion.Spring(0.5, 0.85)) { running = true },
            TourStep(1.0, TourMotion.Spring(0.45, 0.8)) { count = 1 },
            TourStep(1.0, TourMotion.Spring(0.45, 0.8)) { count = 2 },
        ), motion = { motion = it }) { revealed = true }
    }

    TourLayout(
        title = stringResource(R.string.onboarding_notifications_title),
        detail = stringResource(R.string.onboarding_notifications_detail),
        dots = 3,
        revealed = revealed,
        motion = motion,
        art = { LockScreen(running, count, motion) },
        actions = {
            when (access) {
                TourNotificationAccess.On -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = TourColors.muted, modifier = Modifier.size(14.dp))
                        Text(stringResource(R.string.onboarding_notifications_on), color = TourColors.muted, fontSize = 13.sp, lineHeight = 18.sp)
                    }
                    PrimaryButton(stringResource(R.string.onboarding_continue), next, Modifier.testTag("onboarding.next"))
                }
                else -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    val off = access == TourNotificationAccess.Off
                    if (off) Text(stringResource(R.string.onboarding_notifications_off), color = TourColors.muted, fontSize = 13.sp,
                        lineHeight = 18.sp, textAlign = TextAlign.Center)
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        // Later is an answer too: Home does not show the system prompt right after it.
                        LaterButton { activity?.markNotificationPromptAsked(); next() }
                        if (off) PrimaryButton(stringResource(R.string.onboarding_notifications_open_settings), {
                            context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
                        }, Modifier.weight(1f).testTag("onboarding.next"))
                        else PrimaryButton(stringResource(R.string.onboarding_notifications_turn_on), {
                            if (activity == null) next()
                            else activity.requestNotificationPermission { granted ->
                                access = readAccess(context, activity)
                                if (granted) next()
                            }
                        }, Modifier.weight(1f).testTag("onboarding.next"))
                    }
                }
            }
        },
    )
}

@Composable
private fun LaterButton(onClick: () -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        Modifier.size(width = 96.dp, height = 48.dp).clip(shape).background(TourColors.surface)
            .border(1.dp, TourColors.muted.copy(alpha = 0.2f), shape)
            .clickable(role = Role.Button, onClick = onClick).testTag("onboarding.later"),
        contentAlignment = Alignment.Center,
    ) { Text(stringResource(R.string.onboarding_notifications_later), color = TourColors.heading, fontSize = 17.sp, fontWeight = FontWeight.SemiBold) }
}

// SF Pro's own line height (about 1.2 times the size) in the art, where SwiftUI sets no leading:
// the Lock Screen has a fixed height, so taller lines would push the last notification out of it.
@Composable
private fun LockScreen(running: Boolean, count: Int, motion: TourMotion) {
    val shape = RoundedCornerShape(32.dp)
    // No added tracking, as SF Pro has none at these sizes: lines then break where iOS breaks them.
    CompositionLocalProvider(LocalTextStyle provides LocalTextStyle.current.copy(letterSpacing = 0.sp)) { LockScreenContent(running, count, motion, shape) }
}

@Composable
private fun LockScreenContent(running: Boolean, count: Int, motion: TourMotion, shape: RoundedCornerShape) {
    Column(
        Modifier.size(width = 290.dp, height = 400.dp).clip(shape)
            .background(Brush.verticalGradient(listOf(Color(0xFF3B3A48), Color(0xFF6E6A7C), Color(0xFFB8A99A))))
            .padding(10.dp)
            .semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.padding(top = 16.dp, bottom = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(stringResource(R.string.onboarding_notifications_date), color = Color.White.copy(alpha = 0.8f), fontSize = 13.sp,
                lineHeight = 16.sp, fontWeight = FontWeight.SemiBold)
            Text("9:41", color = Color.White, fontSize = 52.sp, lineHeight = 62.sp, fontWeight = FontWeight.SemiBold)
        }
        FromTop(running, motion) { LockScreenActivity() }
        FromTop(count > 1, motion) {
            Notification(stringResource(R.string.onboarding_app_task_standup), R.string.onboarding_notifications_standup_done) {
                AppIcon(32.dp)
            }
        }
        FromTop(count > 0, motion) {
            Notification("Frida", R.string.onboarding_notifications_frida) {
                Box {
                    BotFace("09-frida.svg", 32.dp)
                    AppIcon(14.dp, Modifier.align(Alignment.BottomEnd).offset(x = 3.dp, y = 3.dp))
                }
            }
        }
    }
}

/** The app's icon, rounded as iOS rounds it. */
@Composable
private fun AppIcon(size: Dp, modifier: Modifier = Modifier) {
    CurrentAppIcon(modifier.size(size).clip(RoundedCornerShape(size * 0.225f)))
}

/** SwiftUI's `.move(edge: .top).combined(with: .opacity)` in a stack: slides down in, pushing the rest down. */
@Composable
private fun FromTop(visible: Boolean, motion: TourMotion, content: @Composable () -> Unit) {
    AnimatedVisibility(
        visible = visible,
        enter = expandVertically(motion.spec(), expandFrom = Alignment.Top, clip = false) +
            slideInVertically(motion.spec()) { -it } + fadeIn(motion.spec()),
        exit = shrinkVertically(motion.spec(), shrinkTowards = Alignment.Top, clip = false) +
            slideOutVertically(motion.spec()) { -it } + fadeOut(motion.spec()),
    ) { content() }
}

// The onboarding illustration uses fictional data and mirrors the approved Lock Screen design,
// as on iOS.
@Composable
private fun LockScreenActivity() {
    val success = Success
    Column(
        Modifier.fillMaxWidth().background(TourColors.surface, RoundedCornerShape(22.dp)).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            CurrentAppIcon(Modifier.size(20.dp).clip(CircleShape))
            Text("Nuphos", color = TourColors.heading, fontSize = 13.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.widthIn(min = 4.dp).weight(1f))
            Text(stringResource(R.string.onboarding_notifications_running), color = success, fontSize = 12.sp, lineHeight = 14.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.background(success.copy(alpha = 0.12f), CircleShape).padding(horizontal = 8.dp, vertical = 4.dp))
        }
        Row(Modifier.heightIn(min = 40.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            DottedCircle(success, 13.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(stringResource(R.string.onboarding_app_task_review), color = TourColors.heading, fontSize = 13.sp, lineHeight = 16.sp,
                    fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(stringResource(R.string.onboarding_notifications_runtime), color = TourColors.muted, fontSize = 11.sp, lineHeight = 13.sp,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text("4:10", color = TourColors.muted, fontSize = 12.sp, lineHeight = 14.sp,
                style = TextStyle(fontFeatureSettings = "tnum"))
        }
    }
}

/** SF Symbols' `circle.dotted`: a ring of dots. */
@Composable
private fun DottedCircle(color: Color, size: Dp) {
    Canvas(Modifier.size(size)) {
        val dots = 12
        val dot = this.size.minDimension * 0.085f
        val radius = this.size.minDimension / 2 - dot
        for (i in 0 until dots) {
            val angle = 2 * PI * i / dots
            drawCircle(color, dot, center + Offset((radius * cos(angle)).toFloat(), (radius * sin(angle)).toFloat()))
        }
    }
}

/** A notification as iOS draws it on the Lock Screen: light, whatever the app's theme. */
@Composable
private fun Notification(title: String, @StringRes body: Int, icon: @Composable () -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(Color.White.copy(alpha = 0.85f), RoundedCornerShape(20.dp)).padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon()
        Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title, color = Color.Black, fontSize = 13.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                // iOS's secondary label color in the light scheme.
                Text(stringResource(R.string.onboarding_notifications_now), color = Color(0x993C3C43), fontSize = 11.sp, lineHeight = 13.sp)
            }
            Text(stringResource(body), color = Color.Black, fontSize = 13.sp, lineHeight = 16.sp)
        }
    }
}
