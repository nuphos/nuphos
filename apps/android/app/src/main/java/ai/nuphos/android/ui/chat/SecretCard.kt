package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.NuphosSpinner
import kotlinx.coroutines.CancellationException
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAgentStore
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.LockOpen
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * The secure input card for a question listed outside its conversation, in the Inbox or a Bot's chat,
 * as on iOS: saved and replied to in the conversation that asked, once it has loaded.
 */
@Composable
internal fun AskedSecretCard(
    question: BotQuestion,
    part: ChatPart.Tool,
    input: SecretCardState? = null,
) {
    val store = LocalAgentStore.current
    val session = remember(question.sessionId) { store.session(question.sessionId, question.title) }
    LaunchedEffect(session) { if (session.needsLoad) session.load() }
    val error = session.loadError
    when {
        error != null -> Text(error, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
        !session.loaded -> NuphosSpinner(Modifier.size(20.dp))
        else -> SecretCard(part, reply = null, session = session, input = input)
    }
}

/** Lives only in memory. An Inbox can keep it while changing the card's presentation. */
internal class SecretCardState(count: Int, val scope: CoroutineScope) {
    var values by mutableStateOf(List(count) { "" })
    var revealed by mutableStateOf(false)
    var saving by mutableStateOf(false)
    var sent by mutableStateOf(false)
    var failure by mutableStateOf<String?>(null)
}

/**
 * A secret the agent asked for, like the desktop's and iOS's `SecretCard`: a
 * masked field whose value goes straight to a file on the agent's runtime.
 * Only the file's path is sent as the reply. The value is held in plain
 * `remember` state, so it is never saved with the screen's state.
 */
@Composable
internal fun SecretCard(part: ChatPart.Tool, reply: String?, session: ChatSession, input: SecretCardState? = null) {
    val request = part.secretRequest ?: return
    // One value per field; a single secret is the only one.
    val count = request.fields?.size ?: 1
    val cardScope = rememberCoroutineScope()
    val state = input ?: remember(part.toolCallId, count) { SecretCardState(count, cardScope) }
    val complete = state.values.all { it.isNotEmpty() }
    // What the one-line states name: the site of a form's details, else the secret.
    val subject = request.site ?: request.name
    val resources = androidx.compose.ui.platform.LocalResources.current

    // The value reached the runtime, or was sealed for the connector: sent from here, or the reply says so (Desktop and iOS send the same text).
    val saved = state.sent || reply?.startsWith(ChatPart.Tool.SecretRequest.savedReply(request.name)) == true
    if (saved) return SecretLine(Icons.Outlined.Lock, stringResource(if (request.forConnector) R.string.composer_secret_connector_saved else R.string.composer_secret_saved, subject))
    if (reply != null) return SecretLine(Icons.Outlined.LockOpen, stringResource(R.string.composer_secret_closed, subject))

    val blocked = when {
        !session.isOwner -> stringResource(R.string.composer_secret_owner_only)
        session.isStreaming -> stringResource(R.string.composer_secret_busy)
        else -> null
    }
    fun submit() {
        if (!complete || state.saving || blocked != null) return
        val secrets = state.values
        state.saving = true
        state.failure = null
        state.scope.launch {
            try {
                session.provideSecrets(secrets, part)
                state.values = List(count) { "" }
                state.sent = true
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                state.failure = resources.getString(
                    if (request.forConnector) R.string.composer_secret_connector_save_failed else R.string.composer_secret_save_failed,
                    e.message ?: resources.getString(R.string.composer_unknown_error),
                )
            } finally {
                state.saving = false
            }
        }
    }

    val fields = request.fields
    val singleSecret = fields == null
    val colors = MaterialTheme.colorScheme
    val headingStyle = if (singleSecret) IosText.footnote else MaterialTheme.typography.bodyMedium
    val captionStyle = if (singleSecret) IosText.caption else MaterialTheme.typography.labelSmall
    val hairline = colors.onSurface.copy(alpha = 0.08f)
    Surface(
        shape = MaterialTheme.shapes.large,
        color = if (singleSecret) IosColor.raised else colors.surfaceContainerLow,
        border = BorderStroke(1.dp, if (singleSecret) hairline else colors.outlineVariant),
        modifier = Modifier.fillMaxWidth().testTag("secret-card:${part.toolCallId}"),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Outlined.Lock, null, Modifier.size(if (singleSecret) 12.dp else 16.dp), tint = colors.onSurfaceVariant)
                if (request.site != null) {
                    Text(stringResource(R.string.composer_secret_details_needed, request.site), style = headingStyle, fontWeight = FontWeight.Medium)
                } else {
                    Text(stringResource(R.string.composer_secret_needed), style = headingStyle, fontWeight = FontWeight.Medium)
                    Text(request.name, style = if (singleSecret) IosText.subheadline else headingStyle, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium)
                }
            }
            if (request.reason.isNotEmpty()) {
                Text(
                    request.reason,
                    style = if (singleSecret) IosText.footnote else MaterialTheme.typography.bodySmall,
                    color = if (singleSecret) colors.onSurfaceVariant else colors.onSurface,
                )
            }
            if (fields == null) {
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    val actionMaxWidth = maxWidth * 0.6f
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val fieldShape = MaterialTheme.shapes.extraSmall
                        val fieldColor = if (blocked == null && !state.saving) colors.onSurface else colors.onSurfaceVariant
                        val fieldStyle = IosText.footnote.copy(fontFamily = FontFamily.Monospace)
                        BasicTextField(
                            value = state.values[0],
                            onValueChange = { state.values = listOf(it) },
                            modifier = Modifier.weight(1f).testTag("secret-value:${part.toolCallId}"),
                            enabled = blocked == null && !state.saving,
                            singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            textStyle = fieldStyle.copy(color = fieldColor),
                            cursorBrush = SolidColor(fieldColor),
                            keyboardOptions = KeyboardOptions(
                                capitalization = KeyboardCapitalization.None,
                                autoCorrectEnabled = false,
                                keyboardType = KeyboardType.Password,
                                imeAction = ImeAction.Send,
                            ),
                            keyboardActions = KeyboardActions(onSend = { submit() }),
                            decorationBox = { input ->
                                Box(
                                    Modifier.fillMaxWidth()
                                        .background(colors.surface, fieldShape)
                                        .border(1.dp, hairline, fieldShape)
                                        .padding(horizontal = 10.dp, vertical = 7.dp),
                                ) {
                                    if (state.values[0].isEmpty()) {
                                        Text(
                                            stringResource(R.string.composer_paste_value),
                                            style = fieldStyle,
                                            color = colors.onSurfaceVariant,
                                            maxLines = 1,
                                        )
                                    }
                                    input()
                                }
                            },
                        )
                        NuphosFilledButton(
                            onClick = ::submit,
                            enabled = complete && !state.saving && blocked == null,
                            modifier = Modifier.widthIn(max = actionMaxWidth).heightIn(min = 48.dp),
                            shape = MaterialTheme.shapes.small,
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                        ) {
                            Text(
                                stringResource(if (state.saving) R.string.composer_saving else R.string.composer_send_securely),
                                style = IosText.callout,
                                fontWeight = FontWeight.Medium,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                }
            } else {
                fields.forEachIndexed { index, field ->
                    NuphosFormField(
                        value = state.values[index],
                        onValueChange = { new -> state.values = state.values.toMutableList().also { it[index] = new } },
                        enabled = blocked == null && !state.saving,
                        singleLine = true,
                        label = { Text(field.label) },
                        textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                        visualTransformation = if (state.revealed) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.None,
                            autoCorrectEnabled = false,
                            keyboardType = KeyboardType.Password,
                            imeAction = if (index == count - 1) ImeAction.Send else ImeAction.Next,
                        ),
                        keyboardActions = KeyboardActions(onSend = { submit() }),
                        modifier = Modifier.fillMaxWidth().testTag(
                            "secret-value:${part.toolCallId}:${field.name}",
                        ),
                    )
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    NuphosFilledButton(onClick = ::submit, enabled = complete && !state.saving && blocked == null) {
                        Text(if (state.saving) stringResource(R.string.composer_saving) else stringResource(R.string.composer_send_securely))
                    }
                    // A mistyped ID number or date is costly, so a form's details can be checked before sending.
                    NuphosTextButton(onClick = { state.revealed = !state.revealed }, modifier = Modifier.testTag("secret-reveal:${part.toolCallId}")) {
                        Text(stringResource(if (state.revealed) R.string.composer_secret_hide else R.string.composer_secret_reveal))
                    }
                }
            }
            state.failure?.let { Text(it, style = captionStyle, color = colors.error) }
            Text(
                blocked ?: request.site?.let { stringResource(R.string.composer_secret_fields_footer, it) }
                    ?: stringResource(if (request.forConnector) R.string.composer_secret_connector_footer else R.string.composer_secret_footer),
                style = captionStyle, color = colors.onSurfaceVariant)
        }
    }
}

/** The answered card: one line, no field. */
@Composable
private fun SecretLine(icon: ImageVector, text: String) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Icon(icon, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
