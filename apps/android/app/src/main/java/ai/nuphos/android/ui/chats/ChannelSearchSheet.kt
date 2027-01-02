package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.model.ChatTime
import ai.nuphos.android.session.ChannelSearch
import ai.nuphos.android.ui.components.LocalNuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosModalBottomSheet
import ai.nuphos.android.ui.components.NuphosSheetTopBar
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.SearchField
import ai.nuphos.android.ui.components.rememberAnimatedDismiss
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** Search in a chat's ⋯: the messages with the words typed, newest first. A tap goes to the message. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChannelSearchSheet(search: ChannelSearch, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    var typed by remember { mutableStateOf("") }
    val query = typed.trim()
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(query.isNotEmpty(), attempt) { if (query.isNotEmpty()) search.read() }
    LaunchedEffect(query, search.next) { search.match(query) }
    NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background) {
        NuphosSheetTopBar(modifier = Modifier.fillMaxSize().imePadding().testTag("chat-search-sheet"), header = {
            Box(Modifier.padding(top = 10.dp)) {
                SearchField(typed, { typed = it }, stringResource(R.string.chats_search_placeholder), onCancel = rememberAnimatedDismiss(onDismiss))
            }
        }) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(top = LocalNuphosSheetTopInset.current, bottom = 24.dp)) {
                if (query.isEmpty()) return@LazyColumn
                items(search.hits, key = { it.id }) { Hit(it) { onPick(it.id) } }
                item { Status(search) { attempt++ } }
            }
        }
    }
}

@Composable
private fun Hit(hit: ChannelSearch.Hit, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).testTag("chat-search-hit").padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(hit.name, Modifier.weight(1f), style = IosText.footnote, color = LocalMuted.current, maxLines = 1, overflow = TextOverflow.Ellipsis)
            hit.sentAt?.let { Text(ChatTime.label(it), style = IosText.footnote, color = LocalMuted.current, maxLines = 1) }
        }
        val heading = MaterialTheme.colorScheme.primary
        Text(buildAnnotatedString {
            append(hit.excerpt.text)
            hit.excerpt.mention?.let { addStyle(SpanStyle(color = heading), it.first, it.last + 1) }
        }, style = IosText.subheadline, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** How far the search is, under what it found. */
@Composable
private fun Status(search: ChannelSearch, onRetry: () -> Unit) {
    @Composable fun Say(text: String, modifier: Modifier = Modifier) = Text(text, modifier, style = IosText.footnote, color = LocalMuted.current)
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (search.failed) Row(verticalAlignment = Alignment.CenterVertically) {
            Say(stringResource(R.string.chats_search_failed), Modifier.weight(1f))
            NuphosTextButton(onClick = onRetry) { Text(stringResource(R.string.chats_members_retry)) }
        } else if (!search.complete) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Spinner()
            Say(stringResource(R.string.chats_search_loading))
        } else if (search.hits.isEmpty()) Say(stringResource(R.string.chats_search_none))
        if (search.unreadable) Say(stringResource(R.string.chats_search_unreadable))
    }
}
