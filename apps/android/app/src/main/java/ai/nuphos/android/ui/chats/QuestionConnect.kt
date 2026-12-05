package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.Words
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.session.PersonalSignIn
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.chat.CredentialPickerSheet
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalContext
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch

/**
 * An integration card's "Choose credentials", the same in the Inbox and a Bot's chat: the member's own
 * credentials are added as named, with no picker, after signing in to any not connected yet; otherwise the
 * asking conversation's picker, offering only the providers the question asks for. Cancel or a swipe leaves
 * the conversation as it was; Done saves the selection, and the server answers the question it covers, or
 * the card says why not.
 */
@Composable
fun rememberQuestionConnect(open: OpenQuestions?, allowed: () -> Boolean): (BotQuestion) -> Unit {
    val scope = rememberCoroutineScope()
    val store = LocalAgentStore.current
    val connectors = LocalConnectorsStore.current
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // The question whose conversation's credentials are being chosen, with its selection as edited in the picker.
    var connecting by remember { mutableStateOf<BotQuestion?>(null) }
    var selection by remember { mutableStateOf(CredentialSelection()) }
    connecting?.let { question ->
        CredentialPickerSheet(selection, onSelectionChange = { selection = it }, onDismiss = { connecting = null },
            providers = question.request.providers, onConfirm = {
                connecting = null
                if (open != null && allowed()) scope.launch { open.select(selection, question) }
            })
    }

    /** Signs in to the member's own [provider] in the browser and is back once the app is in front again. */
    suspend fun signIn(provider: String): PersonalSignIn {
        val teamId = open?.workspaceId ?: connectors?.team?.id
        if (connectors == null || teamId == null) return PersonalSignIn.Failed(Words(R.string.storetext_connectors_start_failed))
        val result = connectors.connectPersonal(provider, teamId) { url ->
            CustomTabsIntent.Builder().setShareState(CustomTabsIntent.SHARE_STATE_OFF).build().launchUrl(context, url.toUri())
            // Back in front, or the return already ended it: a pause as brief as the return's may not be seen.
            merge(flow {
                lifecycle.currentStateFlow.first { !it.isAtLeast(Lifecycle.State.RESUMED) }
                lifecycle.currentStateFlow.first { it.isAtLeast(Lifecycle.State.RESUMED) }
                emit(true)
            }, snapshotFlow { connectors.personalPending == null }.filter { it }).first()
        }
        // Reloaded so the next question finds it.
        if (result == PersonalSignIn.Saved) store.loadCredentialOptions(force = true)
        return result
    }

    return { question ->
        if (open != null) scope.launch {
            val own = question.personalCredentials
            if (own != null) {
                store.loadCredentialOptions()
                val connected = store.credentialCatalog?.allItems
                    ?.filter { it.provider.selectionKey == "personalCredentialIds" }?.map { it.id }?.toSet()
                if (allowed()) open.useOwn(own, question, connected, ::signIn)
            } else open.storedSelection(question)?.let { selection = it; connecting = question }
        }
    }
}
