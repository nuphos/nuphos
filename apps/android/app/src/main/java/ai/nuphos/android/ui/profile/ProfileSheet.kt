package ai.nuphos.android.ui.profile

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.platform.testTag
import androidx.compose.material3.Icon
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.ui.LocalAuthSession
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.BuildConfig
import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.R

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProfileSheet(user: NuphosUser, workspaceName: String? = null, onWorkspace: (() -> Unit)? = null, workspacePicker: (@Composable (onBack: () -> Unit, onMembers: (() -> Unit)?) -> Unit)? = null, teamId: String? = null, showIntegrations: Boolean = false, membersPage: (@Composable (onClose: () -> Unit) -> Unit)? = null, onMembersClosed: () -> Unit = {}, onDismiss: () -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val injectedVoice = ai.nuphos.android.voice.LocalVoiceServices.current
    val voiceServices = remember(context, injectedVoice) { injectedVoice ?: ai.nuphos.android.voice.deviceVoiceServices(context) }
    val auth = LocalAuthSession.current
    var computerNotifications by remember(auth.generation, teamId) { mutableStateOf(false) }
    val subscriptionToken = auth.token
    val canSubscribe = teamId != null && subscriptionToken != null && auth.aiAllowed &&
        ai.nuphos.android.data.BackendOrigin.supportsCloudPush()
    var showingConnectors by remember(auth.generation) { mutableStateOf(false) }
    var choosingWorkspace by remember(auth.generation) { mutableStateOf(false) }
    var showingMembers by remember(auth.generation, teamId) { mutableStateOf(false) }
    var appIcon by remember(user.id) { mutableStateOf(false) }
    var edit by remember(user.id) { mutableStateOf(false) }
    var deletion by remember(user.id) { mutableStateOf(false) }
    var devices by remember(user.id) { mutableStateOf(false) }
    var twoFactor by remember(user.id) { mutableStateOf(TwoFactorResume.take(context)) }
    var vault by remember(user.id) { mutableStateOf(false) }
    var withdraw by remember(user.id) { mutableStateOf(false) }
    val uri = LocalUriHandler.current
    // Every way off the members page: back, leaving the team, and dragging the whole sheet down.
    val closeMembers: () -> Unit = { if (showingMembers) { showingMembers = false; onMembersClosed() } }
    AccountSheet({ closeMembers(); onDismiss() }) { close ->
        PushedPage(stringResource(R.string.account), close, root = true, titleTag = "account-sheet-title", backTag = "account-sheet-close") {
            ProfileContent(
                canWithdraw = auth.aiAllowed,
                consentBusy = auth.consentBusy,
                consentError = auth.consentError,
                onDevices = { devices = true },
                onTwoFactor = { twoFactor = true },
                onVault = { vault = true },
                onPrivacy = { uri.openUri("https://nuphos.ai/privacy") },
                onWithdraw = { withdraw = true },
                onDeletion = { deletion = true },
                onAppIcon = { appIcon = true },
                accounts = { SavedAccountsList(auth, allowAdding = true, onSwitch = close, onEditProfile = { edit = true }) },
                voiceSettings = { ai.nuphos.android.voice.VoiceSettingsField(voiceServices) },
                onComputerNotifications = if (canSubscribe) ({ computerNotifications = true }) else null,
                integrations = if (showIntegrations && auth.aiAllowed) ({
                    ProfileAction(stringResource(R.string.account_connectors), disclosure = true, icon = R.drawable.account_connectors,
                        onClick = { showingConnectors = true })
                }) else null,
                privacySettings = {
                    val app = context.applicationContext as NuphosApplication
                    val usageLabel = stringResource(R.string.profile_usage_data)
                    Row(Modifier.fillMaxWidth().heightIn(min = RowMinHeight).padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(usageLabel, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Switch(checked = app.sendUsageData, onCheckedChange = app::updateSendUsageData,
                            modifier = Modifier.testTag("account-usage-data").semantics { contentDescription = usageLabel })
                    }
                },
                appearanceSettings = {
                    val app = context.applicationContext as NuphosApplication
                    val avatarsLabel = stringResource(R.string.account_bot_avatars)
                    Row(Modifier.fillMaxWidth().heightIn(min = RowMinHeight).padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(avatarsLabel, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Switch(checked = app.botAvatarsEnabled, onCheckedChange = app::updateBotAvatars,
                            modifier = Modifier.testTag("account-bot-avatars").semantics {
                                contentDescription = avatarsLabel
                            })
                    }
                },
                workspaceSettings = if (onWorkspace != null || workspacePicker != null || membersPage != null) ({
                    if (onWorkspace != null || workspacePicker != null) {
                        ProfileAction(stringResource(R.string.profile_workspace), subtitle = workspaceName, disclosure = true,
                            onClick = { if (workspacePicker != null) choosingWorkspace = true else onWorkspace?.invoke() })
                    }
                    if (membersPage != null) {
                        if (onWorkspace != null || workspacePicker != null) ProfileDivider(Modifier.testTag("profile-account-line-members"))
                        ProfileAction(stringResource(R.string.members_entry), disclosure = true, onClick = { showingMembers = true })
                    }
                }) else null,
            )
        }
        if (showingConnectors && showIntegrations && auth.aiAllowed) {
            val connectors = ai.nuphos.android.ui.connectors.rememberConnectorsNavigation()
            // Its connected list and accounts push over this whole page, header included, within the sheet.
            val title = stringResource(R.string.account_connectors)
            ai.nuphos.android.ui.connectors.ConnectorsPage(connectors) { catalog ->
                PushedPage(title, { showingConnectors = false }, titleTag = "account-connectors-title",
                    actions = { ai.nuphos.android.ui.connectors.ConnectedEntry(connectors) }) { catalog() }
            }
        }
        if (choosingWorkspace && workspacePicker != null) {
            PushedPage(stringResource(R.string.profile_workspace), { choosingWorkspace = false }) {
                // Team members pushes over the switcher, and back returns to it.
                workspacePicker({ choosingWorkspace = false }, if (membersPage != null) ({ showingMembers = true }) else null)
            }
        }
        if (showingMembers && membersPage != null) {
            PushedPage(stringResource(R.string.members_title), closeMembers, titleTag = "members-title") {
                // Leaving the team closes the whole sheet, animating it down like the X.
                membersPage { closeMembers(); close() }
            }
        }
        if (computerNotifications && canSubscribe) {
            ComputerNotificationsSheet(subscriptionToken, teamId) { computerNotifications = false }
        }
        if (edit) EditProfileSheet(user = auth.user ?: user, onDismiss = { edit = false })
        if (devices) SignedInDevicesSheet(onDismiss = { devices = false })
        if (twoFactor) TwoFactorSheet(onDismiss = { twoFactor = false })
        if (vault) ai.nuphos.android.ui.vault.VaultPage(onDismiss = { vault = false })
        if (deletion) AccountDeletionSheet(onDismiss = { deletion = false })
        if (appIcon) AppIconSheet(onDismiss = { appIcon = false })
        if (withdraw) {
            AlertDialog(
                onDismissRequest = { withdraw = false },
                title = { Text(stringResource(R.string.profile_withdraw_title)) },
                text = { Text(stringResource(R.string.profile_withdraw_body)) },
                confirmButton = { TextButton(enabled = !auth.consentBusy, onClick = { withdraw = false; auth.setAIConsent(false) }) { Text(stringResource(R.string.profile_withdraw_confirm)) } },
                dismissButton = { TextButton(onClick = { withdraw = false }) { Text(stringResource(R.string.cancel)) } },
            )
        }
    }
}

// Measured from the iOS Account page (List, insetGrouped); iOS points are used as dp.
private val RowMinHeight = 51.5.dp
private val CardShape = RoundedCornerShape(26.dp)

@Composable
internal fun ProfileContent(
    canWithdraw: Boolean,
    consentBusy: Boolean,
    consentError: String?,
    onDevices: () -> Unit,
    onTwoFactor: () -> Unit,
    onVault: (() -> Unit)? = null,
    onPrivacy: () -> Unit,
    onWithdraw: () -> Unit,
    onDeletion: () -> Unit,
    onAppIcon: () -> Unit = {},
    privacySettings: (@Composable () -> Unit)? = null,
    voiceSettings: @Composable () -> Unit,
    workspaceSettings: (@Composable () -> Unit)? = null,
    onComputerNotifications: (() -> Unit)? = null,
    accounts: (@Composable () -> Unit)? = null,
    appearanceSettings: (@Composable () -> Unit)? = null,
    integrations: (@Composable () -> Unit)? = null,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Same order as iOS ProfileSheet: accounts, integrations, account, voice, notifications, appearance, privacy, danger zone.
        Column(
            Modifier.widthIn(max = 600.dp).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(17.dp),
        ) {
            if (accounts != null) ProfileGroup(stringResource(R.string.account_signed_in_accounts)) { accounts() }
            if (integrations != null) ProfileGroup(stringResource(R.string.account_integrations)) { integrations() }
            ProfileGroup(stringResource(R.string.account)) {
                ProfileAction(stringResource(R.string.profile_devices_title), disclosure = true, onClick = onDevices)
                ProfileDivider(Modifier.testTag("profile-account-line-devices"))
                if (onVault != null) {
                    ProfileAction(stringResource(R.string.vault_title), disclosure = true, onClick = onVault)
                    ProfileDivider(Modifier.testTag("profile-account-line-vault"))
                }
                ProfileAction(stringResource(R.string.profile_two_factor), disclosure = true, onClick = onTwoFactor)
                if (workspaceSettings != null) {
                    ProfileDivider(Modifier.testTag("profile-account-line-workspace"))
                    workspaceSettings()
                }
            }
            ProfileGroup(
                stringResource(R.string.shell_voice_input),
                footer = "${stringResource(R.string.shell_voice_subscription)} ${stringResource(R.string.shell_voice_prompt_help)}",
            ) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) { voiceSettings() }
            }
            if (onComputerNotifications != null) {
                ProfileGroup(stringResource(R.string.account_notifications), footer = stringResource(R.string.computer_notifications_help)) {
                    ProfileAction(stringResource(R.string.account_computer_alerts), disclosure = true,
                        onClick = onComputerNotifications)
                }
            }
            ProfileGroup(stringResource(R.string.account_appearance), footer = if (appearanceSettings != null) stringResource(R.string.account_bot_avatars_help) else null) {
                if (appearanceSettings != null) {
                    appearanceSettings()
                    ProfileDivider()
                }
                ProfileAction(stringResource(R.string.profile_group_app_icon), disclosure = true, onClick = onAppIcon)
            }
            ProfileGroup(
                stringResource(R.string.profile_group_privacy),
                footer = if (privacySettings != null) stringResource(R.string.profile_usage_data_help) else null,
            ) {
                if (privacySettings != null) {
                    privacySettings()
                    ProfileDivider()
                }
                ProfileAction(stringResource(R.string.profile_privacy_policy), onClick = onPrivacy)
                ProfileDivider()
                if (canWithdraw) {
                    ProfileAction(stringResource(R.string.profile_withdraw_action), enabled = !consentBusy, onClick = onWithdraw)
                } else {
                    Text(stringResource(R.string.profile_ai_sharing_off), style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.fillMaxWidth().heightIn(min = RowMinHeight).padding(horizontal = 16.dp, vertical = 14.dp))
                }
                consentError?.let {
                    Text(it, modifier = Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
                }
            }
            ProfileGroup(stringResource(R.string.account_danger_zone)) {
                ProfileAction(stringResource(R.string.account_delete_account), destructive = true, disclosure = true,
                    icon = R.drawable.box_delete_trash, onClick = onDeletion)
            }
            Column(
                Modifier.fillMaxWidth().padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Image(painterResource(R.drawable.nuphos_icon), contentDescription = null, modifier = Modifier.size(36.dp))
                Text("Nuphos", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text("${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("account-version"))
            }
        }
    }
}

@Composable
private fun ProfileGroup(title: String, footer: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column {
        Text(
            title,
            // SwiftUI inset-grouped section headers have a 40pt cell at the default text size.
            modifier = Modifier.testTag("profile-header-$title").fillMaxWidth().heightIn(min = 40.dp).wrapContentHeight()
                .padding(horizontal = 16.dp, vertical = 6.dp),
            style = MaterialTheme.typography.bodyLarge.copy(fontSize = 17.sp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Surface(modifier = Modifier.testTag("profile-group-$title"), shape = CardShape, color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxWidth(), content = content)
        }
        if (footer != null) Text(
            footer,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ProfileAction(
    label: String,
    enabled: Boolean = true,
    destructive: Boolean = false,
    disclosure: Boolean = false,
    subtitle: String? = null,
    icon: Int? = null,
    onClick: () -> Unit,
) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = RowMinHeight),
        shape = RoundedCornerShape(0.dp),
        colors = androidx.compose.material3.ButtonDefaults.textButtonColors(
            contentColor = if (destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) Icon(
                painterResource(icon),
                contentDescription = null,
                modifier = Modifier.padding(start = 4.dp, end = 20.dp).size(16.dp),
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(label, style = MaterialTheme.typography.bodyLarge)
                subtitle?.takeIf { it.isNotEmpty() }?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                }
            }
            if (disclosure) Icon(
                painterResource(R.drawable.chats_lucide_chevron_right),
                contentDescription = null,
                modifier = Modifier.padding(start = 8.dp).size(18.dp)
                    .scale(scaleX = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1f else 1f, scaleY = 1f)
                    .testTag("profile-disclosure-$label"),
                tint = MaterialTheme.colorScheme.outline,
            )
        }
    }
}

/** Internal rows share their text inset; the group itself has no top/bottom rule. */
@Composable
private fun ProfileDivider(modifier: Modifier = Modifier) {
    HorizontalDivider(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).then(modifier),
        thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
}
