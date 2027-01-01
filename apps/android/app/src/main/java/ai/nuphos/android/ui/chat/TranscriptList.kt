package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import ai.nuphos.android.ui.components.nuphosClearOfTopBar
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.R
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource

/**
 * The space under a row, by what the row is, as iOS `rowSpacing` (ConversationView.swift:524-534):
 * an answer closes a turn, so it gets the most room; an answered question sits close to what follows.
 */
internal fun transcriptRowSpacing(row: ChatRow, next: ChatRow? = null): Dp = when {
    // iOS draws a message's emoji inside the message's own row, 6 under it (`VStack(spacing: 6)`),
    // and the message's spacing goes under the emoji instead.
    next is ChatRow.Reactions && next.messageId == row.messageIdOrNull() -> 6.dp
    else -> messageRowSpacing(row)
}

private fun ChatRow.messageIdOrNull(): String? = when (this) {
    is ChatRow.User -> messageId
    is ChatRow.AssistantText -> messageId
    else -> null
}

private fun messageRowSpacing(row: ChatRow): Dp = when (row) {
    is ChatRow.AssistantText -> 28.dp
    is ChatRow.User, is ChatRow.Failed -> 22.dp
    is ChatRow.Timestamp -> 14.dp
    is ChatRow.Reasoning, is ChatRow.Tool, is ChatRow.ToolRun, is ChatRow.Work,
    is ChatRow.Memory, is ChatRow.MemoryRecall, is ChatRow.Downloads -> 14.dp
    is ChatRow.Activity, is ChatRow.Hint, is ChatRow.Event -> 18.dp
    is ChatRow.Answered -> 6.dp
    is ChatRow.Question -> 14.dp
    // Under the emoji, the space its message would have had: a person's message 22, an answer 28.
    is ChatRow.Reactions -> if (row.mine) 22.dp else 28.dp
    // Android's own 1 dp end marker: it adds nothing under the last row.
    ChatRow.Bottom -> 0.dp
}

/**
 * Follow content only while the reader is at the end or explicitly asks for it.
 * [bottomInset] is what the screen lays over the list's bottom edge: the last row and the button stay above it.
 * [jumpTo] is a row to bring to the top once, in place of the end; [onJumped] says it is there.
 */
@Composable
internal fun TranscriptList(
    rows: List<ChatRow>,
    latestRequest: Int,
    modifier: Modifier = Modifier,
    state: LazyListState = rememberLazyListState(),
    bottomInset: Dp = 0.dp,
    jumpTo: String? = null,
    onJumped: () -> Unit = {},
    content: @Composable (ChatRow) -> Unit,
) {
    var following by remember(state) { mutableStateOf(jumpTo == null) }
    var autoScrolling by remember(state) { mutableStateOf(false) }
    var userScrolling by remember(state) { mutableStateOf(false) }
    var seenRequest by remember(state) { mutableStateOf(latestRequest) }
    var jumpRequest by remember(state) { mutableStateOf(0) }

    LaunchedEffect(state) {
        state.interactionSource.interactions.collect { interaction ->
            if (interaction is DragInteraction.Start) {
                userScrolling = true
                following = false
            }
        }
    }
    LaunchedEffect(state) {
        snapshotFlow { state.isScrollInProgress }.collect { scrolling ->
            if (scrolling && !autoScrolling) {
                userScrolling = true
                following = false
            } else if (!scrolling && userScrolling) {
                userScrolling = false
                following = !state.canScrollForward
            }
        }
    }
    val viewportEnd = state.layoutInfo.viewportEndOffset
    LaunchedEffect(rows, latestRequest, following, jumpRequest, viewportEnd) {
        if (latestRequest != seenRequest) {
            seenRequest = latestRequest
            following = true
        }
        if (following && rows.isNotEmpty()) {
            autoScrolling = true
            try {
                withFrameNanos { }
                state.scrollToItem(rows.lastIndex)
            } finally {
                autoScrolling = false
            }
        }
    }
    // Rows can grow after the initial jump (e.g. an inline plan finishes loading).
    // While still following, keep the latest row in view; a reader scroll stops following.
    val lastIndex by rememberUpdatedState(rows.lastIndex)
    LaunchedEffect(state) {
        snapshotFlow { following && !userScrolling && state.canScrollForward }
            .collect { behind ->
                if (behind && lastIndex >= 0) {
                    autoScrolling = true
                    // As the initial jump: a scroll during a measure pass throws.
                    try {
                        withFrameNanos { }
                        state.scrollToItem(lastIndex)
                    } finally {
                        autoScrolling = false
                    }
                }
            }
    }
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val jumped by rememberUpdatedState(onJumped)
    val shown by rememberUpdatedState(rows)
    LaunchedEffect(state, jumpTo) {
        if (jumpTo == null) return@LaunchedEffect
        following = false
        autoScrolling = true
        try {
            // Two frames: a scroll to the end that was already under way finishes first.
            repeat(2) { withFrameNanos { } }
            val index = shown.indexOfFirst { it.id == jumpTo }
            if (index >= 0) state.scrollToItem(index)
            // At the end anyway: keep following it.
            following = !state.canScrollForward
        } finally {
            autoScrolling = false
        }
        jumped()
    }
    val scrollToLatest = stringResource(R.string.chat_scroll_to_latest)
    Box(modifier) {
        LazyColumn(
            state = state,
            modifier = Modifier.fillMaxSize().testTag("transcript-list").dismissKeyboardOnTap(focusManager) { keyboard?.hide() },
            // iOS `additionalInsets`: 12 above the first row and 12 under the last (TranscriptList.swift:95).
            contentPadding = PaddingValues(start = 16.dp, top = 12.dp + LocalNuphosChromeInsets.current.calculateTopPadding(), end = 16.dp, bottom = 12.dp + bottomInset),
        ) {
            itemsIndexed(rows, key = { _, row -> row.id }) { index, row ->
                Column(Modifier.padding(bottom = transcriptRowSpacing(row, rows.getOrNull(index + 1)))) { content(row) }
            }
        }
        // iOS `latestButton` (TranscriptList.swift:189-203): a filled, neutral capsule with the Lucide arrow, 16 from the side and 12 up.
        if (!following) Surface(
            onClick = { following = true; jumpRequest++ },
            modifier = Modifier.align(Alignment.BottomEnd).padding(end = 16.dp, bottom = 12.dp + bottomInset).nuphosClearOfTopBar().size(40.dp)
                .semantics { contentDescription = scrollToLatest },
            shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainer, contentColor = MaterialTheme.colorScheme.onSurface,
        ) { Box(contentAlignment = Alignment.Center) { Icon(painterResource(R.drawable.chat_lucide_arrow_down), null, Modifier.size(18.dp)) } }
    }
}

/**
 * A tap on the transcript puts the keyboard away, as on iOS (#7881). It only watches: the pointer is not consumed, so
 * links, buttons, selection and long presses underneath behave as before. A drag, or a press held long enough to open a menu, is not a tap.
 */
private fun Modifier.dismissKeyboardOnTap(focus: FocusManager, hide: () -> Unit): Modifier = pointerInput(Unit) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val deadline = down.uptimeMillis + viewConfiguration.longPressTimeoutMillis
        val slop = viewConfiguration.touchSlop
        while (true) {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            val change = event.changes.firstOrNull { it.id == down.id } ?: return@awaitEachGesture
            if (event.changes.size > 1 || (change.position - down.position).getDistance() > slop || change.uptimeMillis > deadline) return@awaitEachGesture
            if (change.changedToUp()) { focus.clearFocus(); hide(); return@awaitEachGesture }
        }
    }
}
