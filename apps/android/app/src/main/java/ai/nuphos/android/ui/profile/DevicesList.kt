package ai.nuphos.android.ui.profile

import ai.nuphos.android.R
import ai.nuphos.android.ui.components.NuphosBackButton
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider

// The parts of the Devices & AI tools page: its bar, grouped sections, rows, buttons and dialog.

private val TitleStyle = TextStyle(fontSize = 20.sp, lineHeight = 25.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp)
private val ButtonStyle = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.sp)
private val DialogTextStyle = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, letterSpacing = 0.sp)
private val CardShape = RoundedCornerShape(24.dp)
private val ButtonShape = RoundedCornerShape(8.dp)
private val DialogShape = RoundedCornerShape(14.dp)
private val RowInset = 16.dp
private val TextInset = 20.dp
private const val PRESSED_SCALE = 0.97f

/** The page under a start-aligned title. */
@Composable
internal fun DevicesPage(title: String, onBack: () -> Unit, content: @Composable () -> Unit) {
    BackHandler(onBack = onBack)
    Column(Modifier.fillMaxSize().background(NuphosTheme.colors.canvas)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            NuphosBackButton(onBack, stringResource(R.string.chats_back), Modifier.testTag("account-page-back"))
            Text(
                title,
                Modifier.weight(1f).testTag("account-page-title").semantics { heading() },
                style = TitleStyle,
                color = NuphosTheme.colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        content()
    }
}

/** What an action answered, shown under the section it belongs to. */
internal data class DevicesNotice(val text: String, val failed: Boolean = false)

@Composable
internal fun DevicesNoticeText(notice: DevicesNotice, tag: String, modifier: Modifier = Modifier) = Text(
    notice.text,
    modifier.padding(horizontal = TextInset).testTag(tag).semantics { liveRegion = LiveRegionMode.Polite },
    style = IosText.footnote,
    color = if (notice.failed) NuphosTheme.colors.attention else NuphosTheme.colors.textTertiary,
)

/** A card of rows, with its name over it and what it is about, or [notice], under it. */
@Composable
internal fun DevicesSection(
    title: String? = null,
    footer: String? = null,
    notice: DevicesNotice? = null,
    noticeTag: String = "devices-notice",
    content: @Composable ColumnScope.() -> Unit,
) {
    Column {
        if (title != null) {
            Text(
                title,
                Modifier.padding(start = TextInset, end = TextInset, bottom = 12.dp).semantics { heading() },
                style = IosText.headline,
                color = NuphosTheme.colors.textTertiary,
            )
        }
        Column(Modifier.fillMaxWidth().clip(CardShape).background(NuphosTheme.colors.sheet), content = content)
        if (footer != null) {
            Text(
                footer,
                Modifier.padding(start = TextInset, end = TextInset, top = 8.dp),
                style = IosText.footnote,
                color = NuphosTheme.colors.textTertiary,
            )
        }
        if (notice != null) DevicesNoticeText(notice, noticeTag, Modifier.padding(top = 8.dp))
    }
}

/** A row of a [DevicesSection]; every row but the [first] has a line over it. */
@Composable
internal fun DevicesRow(
    first: Boolean,
    modifier: Modifier = Modifier,
    verticalPadding: Dp = 10.dp,
    content: @Composable RowScope.() -> Unit,
) {
    val line = NuphosTheme.colors.textPrimary.copy(alpha = 0.08f)
    Row(
        modifier.fillMaxWidth().heightIn(min = 52.dp).drawBehind {
            if (!first) {
                val inset = RowInset.toPx()
                drawRect(line, Offset(if (layoutDirection == LayoutDirection.Ltr) inset else 0f, 0f), Size(size.width - inset, 1.dp.toPx()))
            }
        }.padding(horizontal = RowInset, vertical = verticalPadding),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** A row that is a button. */
@Composable
internal fun DevicesActionRow(label: String, color: Color, first: Boolean = true, enabled: Boolean = true, onClick: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    DevicesRow(
        first,
        Modifier.background(if (pressed) NuphosTheme.colors.sunken else Color.Transparent)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick),
    ) {
        Text(label, style = IosText.body, color = if (enabled) color else NuphosTheme.colors.textTertiary)
    }
}

/** A row's name, an optional [badge] after it, and the lines about it. */
@Composable
internal fun RowScope.DevicesRowText(name: String, lines: List<String>, badge: String? = null) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                name,
                Modifier.weight(1f, fill = false),
                style = IosText.body,
                color = NuphosTheme.colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (badge != null) {
                Text(
                    badge,
                    Modifier.background(NuphosTheme.colors.sunken, ButtonShape).padding(horizontal = 6.dp, vertical = 3.dp),
                    style = IosText.caption2,
                    color = NuphosTheme.colors.textTertiary,
                    maxLines = 1,
                )
            }
        }
        lines.forEach {
            // Two lines on a narrow screen: the time that tells two rows apart is at the end.
            Text(it, style = IosText.footnote, color = NuphosTheme.colors.textTertiary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** A sentence in a row, wrapping, with an optional line under it. */
@Composable
internal fun RowScope.DevicesRowMessage(text: String, detail: String? = null, modifier: Modifier = Modifier) {
    Column(modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(text, style = IosText.body, color = NuphosTheme.colors.textPrimary)
        if (detail != null) Text(detail, style = IosText.footnote, color = NuphosTheme.colors.textTertiary)
    }
}

/** A small button: 36 tall in a 48 touch target. */
@Composable
internal fun DevicesButton(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    destructive: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = NuphosTheme.colors
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Box(
        modifier.clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.scale(if (pressed) PRESSED_SCALE else 1f)
                .background(if (destructive) colors.attention else colors.sunken, ButtonShape)
                .heightIn(min = 36.dp).padding(horizontal = 14.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                label,
                style = ButtonStyle,
                color = when {
                    destructive -> Color.White
                    enabled -> colors.textPrimary
                    else -> colors.textTertiary
                },
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

/** Asks before ending something; Cancel comes first. */
@Composable
internal fun DevicesConfirmDialog(title: String, message: String, action: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    val colors = NuphosTheme.colors
    Dialog(onDismiss, DialogProperties(usePlatformDefaultWidth = false)) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        val dim = if (colors.canvas.luminance() < 0.5f) 0.45f else 0.155f
        SideEffect { window?.setDimAmount(dim) }
        Column(
            Modifier.padding(16.dp).widthIn(max = 320.dp).fillMaxWidth()
                .shadow(16.dp, DialogShape)
                .background(colors.raised, DialogShape)
                .border(0.5.dp, colors.textPrimary.copy(alpha = 0.12f), DialogShape)
                // The buttons' touch targets are 6 taller than they look on each side.
                .padding(start = 24.dp, end = 24.dp, top = 24.dp, bottom = 18.dp)
                .testTag("devices-confirm"),
        ) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(title, Modifier.semantics { heading() }, style = TitleStyle, color = colors.textPrimary)
                Text(message, style = DialogTextStyle, color = colors.textSecondary)
            }
            FlowRow(
                Modifier.fillMaxWidth().padding(top = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            ) {
                DevicesButton(stringResource(R.string.cancel), Modifier.testTag("devices-confirm-cancel"), onClick = onDismiss)
                DevicesButton(action, Modifier.testTag("devices-confirm-action"), destructive = true, onClick = onConfirm)
            }
        }
    }
}
