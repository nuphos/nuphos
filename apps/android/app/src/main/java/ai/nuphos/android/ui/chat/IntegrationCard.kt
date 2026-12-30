package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.R
import ai.nuphos.android.model.AnsweredQuestion
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.MessageAttribution
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAgentStore
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

/**
 * What an agent's integration question offers in the transcript while it is open, as on iOS: pick
 * the connected account for this conversation, or add it in Connectors.
 */
@Composable
internal fun IntegrationCard(part: ChatPart.Tool, session: ChatSession, onOpenConnectors: (() -> Unit)?) {
    val store = LocalAgentStore.current
    var choosing by remember { mutableStateOf(false) }
    // A question naming only the member's own accounts has no team credential to pick.
    val providers = part.integrationProviders
    Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(part.input?.get("question")?.stringValue.orEmpty(), style = MaterialTheme.typography.bodyLarge)
            if (providers.isNotEmpty()) {
                if (session.isOwner) {
                    NuphosTonalButton(onClick = { choosing = true }, modifier = Modifier.testTag("integration-choose")) {
                        Text(stringResource(R.string.chats_question_choose_credentials))
                    }
                    Hint(R.string.chat_integration_pick_hint)
                } else Hint(R.string.chat_integration_owner_hint)
            }
            if (onOpenConnectors != null) {
                NuphosTonalButton(onClick = onOpenConnectors, modifier = Modifier.testTag("integration-connectors")) {
                    Text(stringResource(R.string.monitoring_open_connectors))
                }
                Hint(if (store.selectedTeam?.isAdministrator == true) R.string.chat_integration_connect_hint_admin
                    else R.string.chat_integration_connect_hint_member)
            }
        }
    }
    if (choosing) CredentialPickerSheet(
        selection = (session.credentialAccess ?: CredentialSelection()).reaching(store.credentialCatalog),
        onSelectionChange = session::updateCredentials,
        onDismiss = { choosing = false },
        providers = providers,
    )
}

@Composable
private fun Hint(text: Int) = Text(stringResource(text), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

/** The transcript holds the notice that answered this decision. */
internal fun isAnswered(messages: List<ChatMessage>, part: ChatPart.Tool): Boolean = messages.any { message ->
    message.role == ChatMessage.Role.User && MessageAttribution.parse(message.metadata)?.let { it.id == AnsweredQuestion.SENDER && it.isEvent } == true &&
        AnsweredQuestion.Notice.parse(message.parts.filterIsInstance<ChatPart.Text>().joinToString("") { it.text }.trim())?.requestId == part.decisionRequestId
}
