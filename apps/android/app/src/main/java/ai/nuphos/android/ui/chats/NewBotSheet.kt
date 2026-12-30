package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import ai.nuphos.android.data.ConversationActions
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.ui.components.BotFace
import ai.nuphos.android.R
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import androidx.navigation.NavHostController
import kotlinx.coroutines.launch
import androidx.compose.ui.res.stringResource

/**
 * "+" on Bots: a name and a face. It stays open, with what was picked, until the Bot's chat opens.
 * Once the Bot exists and only its chat is left to make, what was picked can't change any more.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NewBotSheet(
    creating: Boolean,
    error: String?,
    botExists: Boolean,
    pickable: Set<String>?,
    onCreate: (title: String, avatar: String) -> Unit,
    onDismiss: () -> Unit,
    creationAllowed: Boolean = true,
) {
    var name by rememberSaveable { mutableStateOf("") }
    var face by rememberSaveable { mutableStateOf(BotAvatars.draw(null).orEmpty()) }
    // The face drawn at random may be one the team can't pick, and the backend would refuse it.
    LaunchedEffect(pickable) {
        if (pickable != null && face !in pickable) BotAvatars.draw(pickable)?.let { face = it }
    }
    val valid = ConversationActions.validTitle(name) != null
    val nameFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) { nameFocus.requestFocus() }
    val latestCreating by rememberUpdatedState(creating)
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { it != SheetValue.Hidden || !latestCreating })
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(onDismissRequest = { if (!creating) onDismiss() }, sheetState = sheet, dragHandle = null, modifier = Modifier.testTag("new-bot-sheet")) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { NuphosSheetHeader(
            title = stringResource(R.string.chats_new_bot),
            leading = { NuphosCloseButton(onClick = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), contentDescription = stringResource(R.string.cancel), enabled = !creating) },
            actions = {
                if (creating) Box(Modifier.padding(horizontal = 16.dp)) { NuphosSpinner(Modifier.size(16.dp)) }
                else NuphosSheetTextAction(stringResource(R.string.chats_new_bot_create), { onCreate(name.trim(), face) },
                    enabled = valid && creationAllowed, emphasized = true)
            },
        ) }) {
            Column(Modifier.fillMaxWidth()) {
Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().imePadding().padding(horizontal = 20.dp, vertical = 12.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
            BotFace("$face.svg", 88.dp)
            NuphosFormField(name, { name = it }, Modifier.fillMaxWidth().focusRequester(nameFocus).testTag("new-bot-name"), enabled = !botExists && !creating,
                label = { Text(stringResource(R.string.chats_new_bot_name)) }, singleLine = true,
                isError = name.trim().length > 120,
                errorMessage = stringResource(R.string.chats_new_bot_name_too_long),
                supportingText = if (name.trim().length > 120) ({ Text(stringResource(R.string.chats_new_bot_name_too_long)) }) else null)
            // Deliberately said here, which iOS doesn't do: this is a lot to give something new.
            Text(stringResource(R.string.chats_new_bot_full_access),
                Modifier.fillMaxWidth(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            error?.let { Text(it, Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BotAvatars.offered(pickable).forEach { option ->
                    val selected = option == face
                    Box(Modifier.size(48.dp).clip(CircleShape)
                        .border(2.dp, if (selected) MaterialTheme.colorScheme.onSurface else Color.Transparent, CircleShape)
                        .clickable(enabled = !botExists && !creating, role = Role.RadioButton) { face = option }
                        .testTag("new-bot-face:$option")
                        .semantics { contentDescription = faceName(option); this.selected = selected },
                        contentAlignment = Alignment.Center) { BotFace("$option.svg", 40.dp) }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
            }
        }
    }
}

/** `05-rembrandt` as a screen reader should say it. */
private fun faceName(face: String) = face.substringAfter('-').replace('-', ' ')
    .replaceFirstChar { it.uppercase() }

@Composable
internal fun CreateBotDialog(nav: NavHostController, requireCurrentRuntime: Boolean = false, onDismiss: () -> Unit) {
    val store = LocalAgentStore.current
    val team = store.selectedTeam?.id
    val scope = rememberCoroutineScope()
    val auth = LocalAuthSession.current
    val account = auth.user?.id
    val selected = if (account != null && team != null) auth.runtimeSelections.bind(account, team) else null
    fun target() = ai.nuphos.android.session.HomeCreation.botRuntime(store.creationRuntimes, selected?.selectedId)
    // With the remembered runtime unavailable, Create asks for one first, then creates, as on iOS (#3947).
    val picker = if (requireCurrentRuntime) ai.nuphos.android.ui.agent.rememberRuntimeChoice(selected) else null
    var waitingForRuntime by remember(picker) { mutableStateOf<Pair<String, String>?>(null) }
    fun create(title: String, avatar: String) {
        // On the runtime a new chat would use, so the Bot's composer shows it.
        val runtime = if (requireCurrentRuntime) target()?.let { ai.nuphos.android.data.RuntimeBinding(it.id, it.provider, it.label) } else selected?.binding
        scope.launch(kotlinx.coroutines.Dispatchers.Main.immediate) {
            val chat = store.createBot(title, avatar, runtime) ?: return@launch
            onDismiss()
            nav.navigate("channel/${android.net.Uri.encode(chat)}") { launchSingleTop = true }
        }
    }
    val pickable by produceState<Set<String>?>(null) { value = store.pickableFaces() }
    NewBotSheet(store.creatingBot, store.newBotError, store.newBotWaitingForChat != null, pickable,
        onCreate = { title, avatar ->
            if (requireCurrentRuntime && target() == null && store.newBotWaitingForChat == null) waitingForRuntime = title to avatar
            else create(title, avatar)
        },
        onDismiss = { store.forgetNewBot(); onDismiss() },
        creationAllowed = !requireCurrentRuntime || picker != null || target() != null || store.newBotWaitingForChat != null,
    )
    val pending = waitingForRuntime
    if (pending != null && picker != null && picker.isSourceCurrent()) ai.nuphos.android.ui.agent.RuntimeChoiceSheet(picker) {
        waitingForRuntime = null
        // Closed without a pick, the New Bot sheet stays as it was, with what was typed.
        if (target() != null) create(pending.first, pending.second)
    }
}
