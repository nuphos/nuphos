package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.Words
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.session.PersonalSignIn
import ai.nuphos.android.session.rememberPersonalSignInBrowser
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.chat.CredentialPickerSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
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
    val openBrowser = rememberPersonalSignInBrowser(connectors)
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
        val result = connectors.connectPersonal(provider, teamId, openBrowser)
        // Reloaded so the next question finds it.
        if (result == PersonalSignIn.Saved) store.loadCredentialOptions(force = true)
        return result
    }

    return { question ->
        if (open != null) scope.launch {
            val own = question.personalCredentials
            if (own != null) {
                // Read afresh: a provider can refuse an account after the list was last loaded.
                store.loadCredentialOptions(force = true)
                val connected = store.credentialCatalog?.connectedPersonal
                if (allowed()) open.useOwn(own, question, connected, ::signIn)
            } else open.storedSelection(question)?.let { selection = it; connecting = question }
        }
    }
}
