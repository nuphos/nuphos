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
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import ai.nuphos.android.MainActivity
import ai.nuphos.android.R
import ai.nuphos.android.session.TourNotificationAccess
import ai.nuphos.android.ui.components.BotFace
import ai.nuphos.android.ui.profile.CurrentAppIcon

private fun notificationsAllowed(context: Context): Boolean =
    context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

private fun readAccess(context: Context, activity: MainActivity?, allowed: (Context) -> Boolean): TourNotificationAccess =
    TourNotificationAccess.of(granted = allowed(context), asked = activity?.notificationPermissionAsked == true)

/**
 * A lock screen that fills with two notifications as Android shows the app's own, the newest
 * expanded with its reply field, then a way to turn notifications on. As iOS `NotificationsPage`:
 * Turn On shows the system prompt, which Android, as iOS, shows only once
 * ([MainActivity.requestNotificationPermission]); allowing goes on, refusing leaves Later and Open
 * Settings. Later only goes on, so Home shows the system prompt if it was never shown. Coming back
 * from settings shows what changed there.
 *
 * [later] is what Later does, when a caller tells it apart from [next]. [allowed] reads whether
 * notifications are allowed. Device tests stand in for it: the suite allows them for every test, and
 * taking a permission back ends the test process.
 */
@Composable
internal fun NotificationsPage(
    animate: Boolean,
    next: () -> Unit,
    later: () -> Unit = next,
    allowed: (Context) -> Boolean = ::notificationsAllowed,
) {
    val context = LocalContext.current
    val activity = LocalActivity.current as? MainActivity
    var count by remember { mutableIntStateOf(0) }
    var revealed by remember { mutableStateOf(false) }
    var motion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    var access by remember { mutableStateOf(readAccess(context, activity, allowed)) }

    // Back from settings, or from the system prompt, show what changed.
    LifecycleResumeEffect(Unit) {
        access = readAccess(context, activity, allowed)
        onPauseOrDispose {}
    }

    LaunchedEffect(Unit) {
        play(animate, listOf(
            TourStep(0.6, TourMotion.Spring(0.5, 0.85)) { count = 1 },
            TourStep(1.0, TourMotion.Spring(0.45, 0.8)) { count = 2 },
        ), motion = { motion = it }) { revealed = true }
    }

    TourLayout(
        title = stringResource(R.string.onboarding_notifications_title),
        detail = stringResource(R.string.onboarding_notifications_detail),
        dots = 3,
        revealed = revealed,
        motion = motion,
        art = { LockScreen(count, motion) },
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
                        LaterButton(later)
                        if (off) PrimaryButton(stringResource(R.string.onboarding_notifications_open_settings), {
                            context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
                        }, Modifier.weight(1f).testTag("onboarding.next"))
                        else PrimaryButton(stringResource(R.string.onboarding_notifications_turn_on), {
                            if (activity == null) next()
                            else activity.requestNotificationPermission { granted ->
                                access = readAccess(context, activity, allowed)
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
private fun LockScreen(count: Int, motion: TourMotion) {
    val shape = RoundedCornerShape(32.dp)
    // No added tracking, as SF Pro has none at these sizes: lines then break where iOS breaks them.
    CompositionLocalProvider(LocalTextStyle provides LocalTextStyle.current.copy(letterSpacing = 0.sp)) { LockScreenContent(count, motion, shape) }
}

@Composable
private fun LockScreenContent(count: Int, motion: TourMotion, shape: RoundedCornerShape) {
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
        // The newest on top, as Android stacks them.
        FromTop(count > 1, motion) { ReplyNotification() }
        FromTop(count > 0, motion) {
            Notification(stringResource(R.string.onboarding_app_task_standup), R.string.onboarding_notifications_standup_done)
        }
    }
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

/** A notification's header as Android draws it: the app's small icon, its name and the time. */
@Composable
private fun NotificationHeader() {
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        CurrentAppIcon(Modifier.size(16.dp).clip(CircleShape))
        Text("Nuphos · " + stringResource(R.string.onboarding_notifications_now), color = TourColors.muted, fontSize = 11.sp,
            lineHeight = 13.sp, maxLines = 1)
    }
}

// The onboarding illustration uses fictional data. Notifications follow the app's light or dark
// theme, as Android draws them in the system's.
private val NotificationShape = RoundedCornerShape(24.dp)

/** A collapsed notification: header, title and one line of text. */
@Composable
private fun Notification(title: String, @StringRes body: Int) {
    Column(
        Modifier.fillMaxWidth().background(TourColors.surface, NotificationShape).padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        NotificationHeader()
        Text(title, color = TourColors.heading, fontSize = 13.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
            overflow = TextOverflow.Ellipsis)
        Text(stringResource(body), color = TourColors.body, fontSize = 13.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * A Bot's message expanded, as `LocalNotifications` posts it: the Bot's face and words, then the
 * reply field its Reply action opens, so the answer goes back without opening the app.
 */
@Composable
private fun ReplyNotification() {
    Column(
        Modifier.fillMaxWidth().background(TourColors.surface, NotificationShape).padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        NotificationHeader()
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            BotFace("09-frida.svg", 32.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text("Frida", color = TourColors.heading, fontSize = 13.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold)
                Text(stringResource(R.string.onboarding_notifications_frida), color = TourColors.body, fontSize = 13.sp, lineHeight = 16.sp)
            }
        }
        Row(
            Modifier.fillMaxWidth().background(TourColors.sunken, CircleShape).padding(start = 14.dp, end = 6.dp)
                .heightIn(min = 36.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(stringResource(R.string.shell_notification_message), color = TourColors.muted, fontSize = 13.sp, lineHeight = 16.sp,
                modifier = Modifier.weight(1f))
            Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null, tint = TourColors.heading, modifier = Modifier.size(18.dp))
        }
    }
}
