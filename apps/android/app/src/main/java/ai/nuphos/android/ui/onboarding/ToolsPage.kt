package ai.nuphos.android.ui.onboarding

import androidx.annotation.StringRes
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.LaptopMac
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
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.material3.MaterialTheme
import ai.nuphos.android.R
import ai.nuphos.android.session.TourToolPicks
import ai.nuphos.android.ui.connectors.rememberConnectorImageLoader
import coil3.compose.AsyncImage

/** [logo]: the light and dark files in assets/connector-logos, the same art as iOS's `logo-*` images. */
private class Tool(val key: String, val title: String, val logo: Pair<String, String>)

private class ToolGroup(@StringRes val title: Int, val tools: List<Tool>)

private fun tool(key: String, title: String, dark: Boolean = false) =
    Tool(key, title, "logo-$key-light.svg" to if (dark) "logo-$key-dark.svg" else "logo-$key-light.svg")

/**
 * The connectors bound by signing in to the provider, which a phone can finish by itself, in
 * Desktop's categories and order, as iOS `toolGroups`. Ones that need keys, a console or a computer
 * are left for the Connectors page.
 */
private val toolGroups = listOf(
    ToolGroup(R.string.onboarding_tools_personal, listOf(tool("gmail", "Gmail"), tool("google-drive", "Google Drive"),
        tool("google-calendar", "Google Calendar"))),
    ToolGroup(R.string.onboarding_tools_communication, listOf(tool("slack", "Slack"), tool("discord", "Discord"))),
    ToolGroup(R.string.onboarding_tools_projects, listOf(tool("linear", "Linear"), tool("jira", "Jira"), tool("asana", "Asana"),
        tool("trello", "Trello"))),
    ToolGroup(R.string.onboarding_tools_docs, listOf(tool("plaud", "Plaud"))),
    ToolGroup(R.string.onboarding_tools_code, listOf(tool("github", "GitHub", dark = true), tool("gitlab", "GitLab"))),
    ToolGroup(R.string.onboarding_tools_cloud, listOf(tool("cloudflare", "Cloudflare"))),
    ToolGroup(R.string.onboarding_tools_monitoring, listOf(tool("sentry", "Sentry"), tool("posthog", "PostHog"))),
)

/** The picked tools as (key, title), in the page's order, for the first Bot's connectors (iOS `createBot`). */
internal fun pickedTools(picks: String): List<Pair<String, String>> {
    val selected = TourToolPicks.keys(picks).toSet()
    return toolGroups.flatMap { it.tools }.filter { it.key in selected }.map { it.key to it.title }
}

/**
 * The tools the Bot should reach, picked as chips; the Bot helps connect them in the first chat. The
 * groups come in one after another. As iOS `ToolsPage`; [picks] lives in the tour ([TourToolPicks]).
 */
@Composable
internal fun ToolsPage(animate: Boolean, picks: String, onPicks: (String) -> Unit, next: () -> Unit) {
    var shown by remember { mutableIntStateOf(0) }
    var revealed by remember { mutableStateOf(false) }
    var motion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    val selected = TourToolPicks.keys(picks)

    LaunchedEffect(Unit) {
        val steps = listOf(TourStep(0.2, null) {}) + toolGroups.map { TourStep(0.12, TourMotion.easeOut(0.35)) { shown += 1 } }
        play(animate, steps, motion = { motion = it }) { revealed = true }
    }

    val header = @Composable { modifier: Modifier ->
        TourHeader(stringResource(R.string.onboarding_tools_title), stringResource(R.string.onboarding_tools_detail), modifier)
    }
    val footer = @Composable { modifier: Modifier ->
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            PageDots(2)
            Reveal(revealed, motion) {
                PrimaryButton(stringResource(if (selected.isEmpty()) R.string.onboarding_skip else R.string.onboarding_continue), next,
                    Modifier.testTag("onboarding.next"))
            }
        }
    }
    val tools = @Composable { modifier: Modifier ->
        Tools(shown, motion, selected, onToggle = { key -> onPicks(TourToolPicks.toggle(picks, key)) }, modifier)
    }

    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        if (maxWidth > maxHeight) {
            val copyWidth = minOf(340.dp, (minOf(maxWidth, 900.dp) - 48.dp - 32.dp) / 2)
            Row(Modifier.widthIn(max = 900.dp).fillMaxWidth().padding(horizontal = 24.dp), horizontalArrangement = Arrangement.spacedBy(32.dp)) {
                Column(Modifier.width(copyWidth).fillMaxHeight()) {
                    Spacer(Modifier.heightIn(min = 12.dp).weight(1f))
                    header(Modifier)
                    Spacer(Modifier.heightIn(min = 16.dp).weight(1f))
                    footer(Modifier.padding(bottom = 12.dp))
                }
                Box(Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState())) { tools(Modifier.padding(vertical = 16.dp)) }
            }
        } else {
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                Column(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Column(
                        Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
                        verticalArrangement = Arrangement.spacedBy(24.dp),
                    ) {
                        header(Modifier.padding(top = if (rememberSideStatusBar()) 40.dp else 12.dp))
                        tools(Modifier)
                    }
                }
                footer(Modifier.widthIn(max = 480.dp).padding(horizontal = 24.dp, vertical = 12.dp))
            }
        }
    }
}

@Composable
private fun Tools(shown: Int, motion: TourMotion, selected: List<String>, onToggle: (String) -> Unit, modifier: Modifier) {
    val rise = with(LocalDensity.current) { 12.dp.toPx() }
    val loader = rememberConnectorImageLoader()
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        toolGroups.forEachIndexed { index, group ->
            val progress by animateFloatAsState(if (shown > index) 1f else 0f, motion.spec(), label = "tool-group")
            Column(Modifier.graphicsLayer { alpha = progress; translationY = (1 - progress) * rise },
                verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(stringResource(group.title), color = TourColors.muted, fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (tool in group.tools) {
                        Chip(tool, on = tool.key in selected, logo = if (dark) tool.logo.second else tool.logo.first, loader = loader) { onToggle(tool.key) }
                    }
                }
            }
        }
        // The rest need keys, a console or a computer to set up.
        val more by animateFloatAsState(if (shown >= toolGroups.size) 1f else 0f, motion.spec(), label = "tool-more")
        Row(Modifier.padding(top = 4.dp).graphicsLayer { alpha = more }, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(Icons.Outlined.LaptopMac, contentDescription = null, tint = TourColors.muted, modifier = Modifier.padding(top = 1.dp).size(16.dp))
            Text(stringResource(R.string.onboarding_tools_more), color = TourColors.muted, fontSize = 13.sp, lineHeight = 18.sp)
        }
    }
}

@Composable
private fun Chip(tool: Tool, on: Boolean, logo: String, loader: coil3.ImageLoader, onToggle: () -> Unit) {
    // Not animated: a chip that widens can wrap its row, and the rows must not slide over each other.
    Row(
        Modifier.height(38.dp).background(TourColors.surface, CircleShape)
            .border(if (on) 1.5.dp else 1.dp, if (on) TourColors.heading else TourColors.muted.copy(alpha = 0.18f), CircleShape)
            .clip(CircleShape)
            .toggleable(value = on, role = Role.Checkbox, onValueChange = { onToggle() })
            .semantics(mergeDescendants = true) { contentDescription = tool.title }
            .testTag("onboarding.tool.${tool.key}")
            .padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AsyncImage(model = "file:///android_asset/connector-logos/$logo", imageLoader = loader, contentDescription = null,
            modifier = Modifier.size(18.dp))
        Text(tool.title, color = TourColors.heading, fontSize = 15.sp, lineHeight = 20.sp, maxLines = 1)
        if (on) Icon(Icons.Outlined.Check, contentDescription = null, tint = TourColors.heading, modifier = Modifier.size(14.dp))
    }
}
