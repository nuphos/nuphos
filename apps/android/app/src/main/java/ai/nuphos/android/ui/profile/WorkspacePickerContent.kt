package ai.nuphos.android.ui.profile

import ai.nuphos.android.R
import ai.nuphos.android.model.Team
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage

/**
 * The team switcher, as iOS's `TeamSwitchSheet` (`ProfileSheet.swift`, #7238): a plain list of teams, each with its
 * avatar and name, the current one checked, then Create or join team (and Team members when [onMembers] is given; Account's
 * Switch team leaves it to the team's own page). It has no
 * header of its own: the toolbar's sheet shows it under a grabber, and the Account page's pushed page already titles it.
 * Opening or dismissing it never selects a team.
 */
@Composable
internal fun WorkspacePickerContent(
    teams: List<Team>,
    selectedId: String?,
    onSelect: (Team) -> Unit,
    onCreate: () -> Unit,
    onMembers: (() -> Unit)?,
) {
    LazyColumn(
        Modifier.fillMaxWidth().heightIn(max = 520.dp).testTag("team-switcher"),
        // `.padding(.horizontal, 12)` and `.padding(.vertical, 20)` around a `VStack` padded 6 more at its ends.
        contentPadding = PaddingValues(horizontal = TeamPickerMetrics.OUTER_HORIZONTAL.dp,
            vertical = (TeamPickerMetrics.OUTER_VERTICAL + TeamPickerMetrics.STACK_VERTICAL).dp),
    ) {
        if (teams.isEmpty()) item {
            Text(stringResource(R.string.profile_workspace_none), Modifier.padding(horizontal = TeamPickerMetrics.ROW_HORIZONTAL.dp, vertical = 16.dp),
                style = IosText.body, color = LocalMuted.current)
        }
        items(teams.distinctBy { it.id }, key = { it.id }) { team ->
            val current = team.id == selectedId
            TeamPickerRow(
                Modifier.semantics { selected = current }.clickable(role = Role.RadioButton) { if (!current) onSelect(team) }
                    .testTag("team-option-${team.id}"),
            ) {
                TeamAvatar(team, TeamPickerMetrics.AVATAR.dp)
                Text(team.name, Modifier.weight(1f), style = IosText.body, fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (current) Icon(painterResource(R.drawable.team_lucide_check), stringResource(R.string.profile_workspace_current),
                    Modifier.size(TeamPickerMetrics.GLYPH.dp).testTag("team-current"), tint = MaterialTheme.colorScheme.onSurface)
            }
            // Under every team, from past the avatar to the list's edge.
            TeamPickerDivider()
        }
        item(key = "team:create") {
            TeamPickerAction(R.drawable.team_lucide_plus, stringResource(R.string.account_team_create_or_join), "team-create", onCreate)
        }
        // iOS shows Team members only with a team selected, under its own divider.
        if (onMembers != null) item(key = "team:members") {
            TeamPickerDivider()
            TeamPickerAction(R.drawable.home_lucide_users, stringResource(R.string.members_title), "team-members", onMembers)
        }
    }
}

/** The 48-in hairline under a row: `Divider().padding(.leading, 48)`, one device pixel as iOS's hairline. */
@Composable
private fun TeamPickerDivider() {
    // `Dp.Hairline` would lay out with no height at all.
    HorizontalDivider(Modifier.padding(start = TeamPickerMetrics.DIVIDER_LEADING.dp).testTag("team-divider"),
        thickness = with(LocalDensity.current) { 1.toDp() }, color = IosColor.separator)
}

/** An action row: a 16dp Lucide glyph centred in a 28 frame, as `LucideIcon(...).frame(width: 28, height: 28)`, and a medium label. */
@Composable
private fun TeamPickerAction(icon: Int, label: String, tag: String, onClick: () -> Unit) {
    TeamPickerRow(Modifier.clickable(role = Role.Button, onClick = onClick).testTag(tag)) {
        Box(Modifier.size(TeamPickerMetrics.AVATAR.dp).testTag("$tag-mark"), contentAlignment = Alignment.Center) {
            Icon(painterResource(icon), null, Modifier.size(TeamPickerMetrics.GLYPH.dp), tint = MaterialTheme.colorScheme.onSurface)
        }
        Text(label, Modifier.weight(1f), style = IosText.body, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)
    }
}

/** A row: `HStack(spacing: 12)`, `.padding(.horizontal, 8)`, `.frame(minHeight: 52)`. */
@Composable
private fun TeamPickerRow(modifier: Modifier, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier.fillMaxWidth().heightIn(min = TeamPickerMetrics.ROW_MIN_HEIGHT.dp).padding(horizontal = TeamPickerMetrics.ROW_HORIZONTAL.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TeamPickerMetrics.SPACING.dp),
        content = content,
    )
}

/**
 * iOS `TeamAvatar`: the team's image, or its first two letters at 0.4 of the size, semibold in `Theme.body` on
 * `Theme.surface`, in a square rounded by a quarter of its size.
 */
@Composable
internal fun TeamAvatar(
    team: Team,
    size: Dp,
    modifier: Modifier = Modifier,
    tag: String = "team-avatar:${team.id}",
) {
    var failed by remember(team.avatarUrl) { mutableStateOf(false) }
    val density = LocalDensity.current
    Box(
        modifier.size(size).clip(RoundedCornerShape(size * TeamPickerMetrics.AVATAR_CORNER_RATIO))
            .background(LocalChatCanvas.current)
            // Hidden from accessibility as iOS's `.accessibilityHidden(true)`, keeping only the tag the tests find it by.
            .clearAndSetSemantics { testTag = tag },
        contentAlignment = Alignment.Center,
    ) {
        val url = team.avatarUrl?.takeIf { it.isNotBlank() && !failed }
        if (url == null) {
            Text(
                team.name.take(2).uppercase(),
                // Initials are fixed artwork inside the avatar box, matching NuphosAvatar.
                fontSize = with(density) { (size * 0.4f).toSp() },
                lineHeight = with(density) { (size * 0.4f).toSp() },
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.secondary,
                maxLines = 1,
                softWrap = false,
            )
        } else {
            AsyncImage(url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.size(size),
                onError = { failed = true })
        }
    }
}

/** `TeamPickerView.swift`'s measures, in points, which the device test reads back. */
internal object TeamPickerMetrics {
    const val OUTER_HORIZONTAL = 12
    const val OUTER_VERTICAL = 20
    const val STACK_VERTICAL = 6
    const val ROW_HORIZONTAL = 8
    const val ROW_MIN_HEIGHT = 52
    const val SPACING = 12
    const val AVATAR = 28
    const val AVATAR_CORNER_RATIO = 0.25f
    const val GLYPH = 16
    const val DIVIDER_LEADING = 48
}
