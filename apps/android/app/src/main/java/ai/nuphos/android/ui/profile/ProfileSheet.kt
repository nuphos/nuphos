package ai.nuphos.android.ui.profile

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.ui.components.NuphosSwitch
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import ai.nuphos.android.voice.ChineseScript
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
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
import ai.nuphos.android.data.AppLanguage
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.ui.components.NuphosAvatar
import androidx.compose.foundation.clickable
import ai.nuphos.android.ui.LocalAuthSession
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.BuildConfig
import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.ThemeMode
import androidx.compose.foundation.selection.selectable
import ai.nuphos.android.R

@OptIn(ExperimentalMaterial3Api::class)
@Composable
/**
 * [team] is the team Home shows. [teamSwitcher] is the Switch team page's list; [onTeamSetup] is Create or join team, the
 * Team row a team-less account has; with [hasTeams] (memberships but none selected) Switch team follows it. Without
 * either callback the sheet has no Team section (the consent screen's Account).
 */
fun ProfileSheet(user: NuphosUser, team: ai.nuphos.android.model.Team? = null, teamSwitcher: (@Composable (onBack: () -> Unit) -> Unit)? = null, onTeamSetup: (() -> Unit)? = null, hasTeams: Boolean = false, teamId: String? = null, showIntegrations: Boolean = false, membersPage: (@Composable (onClose: () -> Unit) -> Unit)? = null, onMembersClosed: () -> Unit = {}, onDismiss: () -> Unit) {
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
    var showingTeam by remember(auth.generation, teamId) { mutableStateOf(false) }
    var showingTeamKey by remember(auth.generation, teamId) { mutableStateOf(false) }
    var showingMembers by remember(auth.generation, teamId) { mutableStateOf(false) }
    var appIcon by remember(user.id) { mutableStateOf(false) }
    var showingWhatsNew by remember(auth.generation) { mutableStateOf(false) }
    var article by remember(auth.generation) { mutableStateOf<String?>(null) }
    val whatsNew = (context.applicationContext as NuphosApplication).whatsNew
    // News about Nuphos Cloud and its apps; a self-hosted server never asks nuphos.ai for it.
    val offersWhatsNew = ai.nuphos.android.data.BackendOrigin.isCloud(auth.serverOrigin)
    if (offersWhatsNew) LaunchedEffect(whatsNew) { whatsNew.refresh() }
    var edit by remember(user.id) { mutableStateOf(false) }
    var deletion by remember(user.id) { mutableStateOf(false) }
    var devices by remember(user.id) { mutableStateOf(false) }
    var twoFactor by remember(user.id) { mutableStateOf(TwoFactorResume.take(context)) }
    var vault by remember(user.id) { mutableStateOf(false) }
    var withdraw by remember(user.id) { mutableStateOf(false) }
    var accountPage by remember(user.id) { mutableStateOf(false) }
    var appearancePage by remember(user.id) { mutableStateOf(false) }
    // Saved: Android restarts the screen in the picked language, back on this page.
    var languagePage by rememberSaveable(user.id) { mutableStateOf(false) }
    var voicePage by remember(user.id) { mutableStateOf(false) }
    var dataSharingPage by remember(user.id) { mutableStateOf(false) }
    val uri = LocalUriHandler.current
    // Every way off the members page: back, leaving the team, and dragging the whole sheet down.
    val closeMembers: () -> Unit = { if (showingMembers) { showingMembers = false; onMembersClosed() } }
    val privacySettings: @Composable () -> Unit = {
                    val app = context.applicationContext as NuphosApplication
                    val usageLabel = stringResource(R.string.profile_usage_data)
                    Row(Modifier.fillMaxWidth().heightIn(min = RowMinHeight).padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(usageLabel, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        NuphosSwitch(checked = app.sendUsageData, onCheckedChange = app::updateSendUsageData,
                            modifier = Modifier.testTag("account-usage-data").semantics { contentDescription = usageLabel })
                    }
    }
    val appearanceSettings: @Composable () -> Unit = {
                    val app = context.applicationContext as NuphosApplication
                    val avatarsLabel = stringResource(R.string.account_bot_avatars)
                    Row(Modifier.fillMaxWidth().heightIn(min = RowMinHeight).padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Icon(painterResource(R.drawable.account_lucide_smile), contentDescription = null,
                            modifier = Modifier.padding(start = 4.dp, end = 20.dp).size(16.dp))
                        Text(avatarsLabel, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        NuphosSwitch(checked = app.botAvatarsEnabled, onCheckedChange = app::updateBotAvatars,
                            modifier = Modifier.testTag("account-bot-avatars").semantics {
                                contentDescription = avatarsLabel
                            })
                    }
    }
    AccountSheet({ closeMembers(); onDismiss() }) { close ->
        PushedPage(stringResource(R.string.account), close, root = true, titleTag = "account-sheet-title", backTag = "account-sheet-close") {
            ProfileContent(
                whatsNew = if (offersWhatsNew) ({
                    ai.nuphos.android.ui.components.DisclosureCard(stringResource(R.string.whats_new_title), R.drawable.composer_lucide_sparkles,
                        onClick = { showingWhatsNew = true }, modifier = Modifier.testTag("account-whats-new"),
                        unreadLabel = if (whatsNew.unread) stringResource(R.string.whats_new_unread) else null)
                }) else null,
                user = auth.user ?: user,
                onAccount = { accountPage = true },
                onAppearance = { appearancePage = true },
                language = if (AppLanguage.canPick) AppLanguage.picked(context)?.name ?: stringResource(R.string.account_theme_system) else null,
                onLanguage = if (AppLanguage.canPick) ({ languagePage = true }) else null,
                onVoice = { voicePage = true },
                onDataSharing = { dataSharingPage = true },
                onDevices = { devices = true },
                onTwoFactor = { twoFactor = true },
                onVault = { vault = true },
                onComputerNotifications = if (canSubscribe) ({ computerNotifications = true }) else null,
                integrations = if (showIntegrations && auth.aiAllowed) ({
                    ProfileAction(stringResource(R.string.account_connectors), disclosure = true, icon = R.drawable.account_connectors,
                        onClick = { showingConnectors = true })
                }) else null,
                // As iOS #7238 (ProfileSheet.swift `teamSection`): the current team, which opens its own page, and Switch team;
                // a team-less account sees only Create or join team.
                teamSection = if (teamSwitcher != null || onTeamSetup != null) ({
                    if (team != null) {
                        ProfileAction(team.name, disclosure = true, onClick = { showingTeam = true },
                            leading = { TeamAvatar(team, 24.dp) }, modifier = Modifier.testTag("account-team-current"))
                        if (teamSwitcher != null) {
                            ProfileDivider()
                            ProfileAction(stringResource(R.string.home_toolbar_switch_team), icon = R.drawable.team_lucide_arrow_left_right,
                                onClick = { choosingWorkspace = true }, modifier = Modifier.testTag("account-team-switch"))
                        }
                    } else {
                        if (onTeamSetup != null) ProfileAction(stringResource(R.string.account_team_create_or_join), icon = R.drawable.team_lucide_plus,
                            onClick = onTeamSetup, modifier = Modifier.testTag("team-setup"))
                        // Memberships but none selected yet: the list to pick one from stays reachable.
                        if (hasTeams && teamSwitcher != null) {
                            if (onTeamSetup != null) ProfileDivider()
                            ProfileAction(stringResource(R.string.home_toolbar_switch_team), icon = R.drawable.team_lucide_arrow_left_right,
                                onClick = { choosingWorkspace = true }, modifier = Modifier.testTag("account-team-switch"))
                        }
                    }
                }) else null,
            )
        }
        if (showingWhatsNew && offersWhatsNew) {
            ai.nuphos.android.ui.whatsnew.WhatsNewPage(whatsNew, onBack = { showingWhatsNew = false }, onOpen = { article = it.url })
            article?.let { ai.nuphos.android.ui.whatsnew.ChangelogArticlePage(it, onBack = { article = null }) }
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
        if (showingTeam && team != null) {
            // As iOS's `TeamDetailView`: the team, then Team members, which pushes over this page.
            PushedPage(team.name, { showingTeam = false }, titleTag = "team-detail-title") {
                TeamDetailContent(team, onMembers = if (membersPage != null) ({ showingMembers = true }) else null,
                    onTeamKey = { showingTeamKey = true })
            }
        }
        if (showingTeamKey && team != null) ai.nuphos.android.ui.vault.TeamKeyPage(team, onDismiss = { showingTeamKey = false })
        if (choosingWorkspace && teamSwitcher != null) {
            PushedPage(stringResource(R.string.home_toolbar_switch_team), { choosingWorkspace = false }, titleTag = "team-switcher-title") {
                teamSwitcher { choosingWorkspace = false }
            }
        }
        if (showingMembers && membersPage != null) {
            PushedPage(stringResource(R.string.members_title), closeMembers, titleTag = "members-title") {
                // Leaving the team closes the whole sheet, animating it down like the X.
                membersPage { closeMembers(); close() }
            }
        }
        if (accountPage) PushedPage(stringResource(R.string.account), { accountPage = false }, titleTag = "account-management-title") {
            AccountManagementContent(
                accounts = { SavedAccountsList(auth, allowAdding = true, onSwitch = close, onEditProfile = { edit = true }) },
                onDeletion = { deletion = true },
            )
        }
        if (appearancePage) PushedPage(stringResource(R.string.account_appearance), { appearancePage = false }, titleTag = "appearance-title") {
            AppearanceContent(appearanceSettings, onAppIcon = { appIcon = true })
        }
        if (languagePage) PushedPage(stringResource(R.string.welcome_language), { languagePage = false }, titleTag = "language-title") {
            LanguageContent(AppLanguage.picked(context), onPick = { AppLanguage.pick(context, it) })
        }
        if (voicePage) PushedPage(stringResource(R.string.shell_voice_input), { voicePage = false }, titleTag = "voice-title") {
            VoiceInputContent(voiceServices.settings) { ai.nuphos.android.voice.VoiceSettingsField(voiceServices) }
        }
        if (dataSharingPage) PushedPage(stringResource(R.string.account_data_sharing), { dataSharingPage = false }, titleTag = "data-sharing-title") {
            DataSharingContent(
                canWithdraw = auth.aiAllowed, consentBusy = auth.consentBusy, consentError = auth.consentError,
                onPrivacy = { uri.openUri("https://nuphos.ai/privacy") }, onWithdraw = { withdraw = true },
                privacySettings = privacySettings,
            )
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
            NuphosAlertDialog(
                onDismissRequest = { withdraw = false },
                title = { Text(stringResource(R.string.profile_withdraw_title)) },
                text = { Text(stringResource(R.string.profile_withdraw_body)) },
                confirmButton = { NuphosDialogButton(enabled = !auth.consentBusy, onClick = { withdraw = false; auth.setAIConsent(false) }) { Text(stringResource(R.string.profile_withdraw_confirm)) } },
                dismissButton = { NuphosDialogButton(onClick = { withdraw = false }) { Text(stringResource(R.string.cancel)) } },
            )
        }
    }
}

// Measured from the iOS Account page (List, insetGrouped); iOS points are used as dp.
private val RowMinHeight = 51.5.dp
private val CardShape = RoundedCornerShape(26.dp)

/**
 * As iOS #7882: the current account's card opens account management, Preferences and Security & privacy list
 * pages, and each page's own controls live behind its row instead of inline.
 */
@Composable
internal fun ProfileContent(
    onDevices: () -> Unit,
    onTwoFactor: () -> Unit,
    onVault: (() -> Unit)? = null,
    user: NuphosUser? = null,
    onAccount: () -> Unit = {},
    onAppearance: () -> Unit = {},
    /** The language Account shows as picked, under the Language row. */
    language: String? = null,
    onLanguage: (() -> Unit)? = {},
    onVoice: () -> Unit = {},
    onDataSharing: () -> Unit = {},
    teamSection: (@Composable () -> Unit)? = null,
    onComputerNotifications: (() -> Unit)? = null,
    integrations: (@Composable () -> Unit)? = null,
    whatsNew: (@Composable () -> Unit)? = null,
) {
    ProfilePageColumn {
        whatsNew?.invoke()
        if (user != null) {
            Surface(Modifier.fillMaxWidth().testTag("account-card"), shape = CardShape, color = MaterialTheme.colorScheme.surface) {
                Row(
                    Modifier.fillMaxWidth().clickable(onClick = onAccount).heightIn(min = 72.dp).padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    NuphosAvatar(user, size = 44.dp)
                    Column(Modifier.weight(1f).padding(start = 14.dp)) {
                        Text(user.displayName.ifEmpty { user.email }, style = MaterialTheme.typography.titleMedium,
                            maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                        if (user.email.isNotEmpty() && user.displayName != user.email) Text(user.email,
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                    }
                    Icon(
                        painterResource(R.drawable.chats_lucide_chevron_right), contentDescription = null,
                        modifier = Modifier.padding(start = 8.dp).size(18.dp)
                            .scale(scaleX = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1f else 1f, scaleY = 1f),
                        tint = MaterialTheme.colorScheme.outline,
                    )
                }
            }
        }
        if (teamSection != null) ProfileGroup(stringResource(R.string.profile_workspace)) { teamSection() }
        ProfileGroup(stringResource(R.string.account_preferences)) {
            if (onComputerNotifications != null) {
                ProfileAction(stringResource(R.string.account_notifications), disclosure = true, icon = R.drawable.account_lucide_bell, onClick = onComputerNotifications)
                ProfileDivider()
            }
            ProfileAction(stringResource(R.string.account_appearance), disclosure = true, icon = R.drawable.account_lucide_contrast, onClick = onAppearance)
            ProfileDivider()
            if (onLanguage != null) {
                ProfileAction(stringResource(R.string.welcome_language), subtitle = language, disclosure = true, icon = R.drawable.dock_lucide_globe, onClick = onLanguage)
                ProfileDivider()
            }
            ProfileAction(stringResource(R.string.shell_voice_input), disclosure = true, icon = R.drawable.composer_lucide_mic, onClick = onVoice)
        }
        if (integrations != null) ProfileGroup(stringResource(R.string.account_integrations)) { integrations() }
        ProfileGroup(stringResource(R.string.account_security_privacy)) {
            ProfileAction(stringResource(R.string.profile_devices_title), disclosure = true, icon = R.drawable.account_lucide_devices, onClick = onDevices)
            ProfileDivider(Modifier.testTag("profile-account-line-devices"))
            ProfileAction(stringResource(R.string.profile_two_factor), disclosure = true, icon = R.drawable.account_lucide_shield_check, onClick = onTwoFactor)
            ProfileDivider()
            if (onVault != null) {
                ProfileAction(stringResource(R.string.vault_title), disclosure = true, icon = R.drawable.composer_lucide_key_round, onClick = onVault)
                ProfileDivider(Modifier.testTag("profile-account-line-vault"))
            }
            ProfileAction(stringResource(R.string.account_data_sharing), disclosure = true, icon = R.drawable.account_lucide_hand, onClick = onDataSharing)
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

@Composable
private fun ProfilePageColumn(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 600.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(17.dp), content = content)
    }
}

/** iOS `AccountManagementView`: the signed-in accounts, then Delete account. */
@Composable
internal fun AccountManagementContent(accounts: (@Composable () -> Unit)?, onDeletion: () -> Unit) {
    ProfilePageColumn {
        if (accounts != null) ProfileGroup(stringResource(R.string.account_signed_in_accounts)) { accounts() }
        ProfileGroup(tag = "danger") {
            ProfileAction(stringResource(R.string.account_delete_account), destructive = true, disclosure = true,
                icon = R.drawable.box_delete_trash, onClick = onDeletion)
        }
    }
}

/** iOS Appearance page: the theme (System, Light, Dark), bot avatars and the app icon. */
@Composable
internal fun AppearanceContent(appearanceSettings: (@Composable () -> Unit)?, onAppIcon: () -> Unit) {
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as? NuphosApplication
    ProfilePageColumn {
        if (app != null) ProfileGroup(stringResource(R.string.account_theme)) {
            val options = listOf(
                ThemeMode.System to stringResource(R.string.account_theme_system),
                ThemeMode.Light to stringResource(R.string.account_theme_light),
                ThemeMode.Dark to stringResource(R.string.account_theme_dark),
            )
            ProfileChoices(options, selected = app.themeMode, tag = { "account-theme-${it.name.lowercase()}" }, onPick = app::updateThemeMode)
        }
        ProfileGroup(tag = "appearance", footer = if (appearanceSettings != null) stringResource(R.string.account_bot_avatars_help) else null) {
            if (appearanceSettings != null) {
                appearanceSettings()
                ProfileDivider()
            }
            ProfileAction(stringResource(R.string.profile_group_app_icon), disclosure = true, icon = R.drawable.account_lucide_app_window, onClick = onAppIcon)
        }
    }
}

/** System, then the languages the welcome screen lists; null is System. */
@Composable
internal fun LanguageContent(picked: AppLanguage.Option?, onPick: (AppLanguage.Option?) -> Unit) {
    ProfilePageColumn {
        ProfileGroup(tag = "language") {
            ProfileChoices(listOf(null to stringResource(R.string.account_theme_system)) + AppLanguage.options.map { it to it.name },
                selected = picked, tag = { "account-language-${it?.code ?: "system"}" }, onPick = onPick)
        }
    }
}

/** One row per option, with a check on the selected one. */
@Composable
private fun <T> ProfileChoices(options: List<Pair<T, String>>, selected: T, tag: (T) -> String, onPick: (T) -> Unit) {
    options.forEachIndexed { index, (option, label) ->
        if (index > 0) ProfileDivider()
        Row(
            Modifier.fillMaxWidth().heightIn(min = RowMinHeight)
                .selectable(selected = option == selected, role = androidx.compose.ui.semantics.Role.RadioButton) { onPick(option) }
                .padding(horizontal = 16.dp).testTag(tag(option)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            if (option == selected) Icon(painterResource(R.drawable.team_lucide_check), contentDescription = null, modifier = Modifier.size(18.dp))
        }
    }
}

@Composable
internal fun VoiceInputContent(settings: ai.nuphos.android.voice.VoiceSettings, voiceSettings: @Composable () -> Unit) {
    var script by remember { mutableStateOf(runCatching { settings.chineseScript }.getOrDefault(ChineseScript.Auto)) }
    ProfilePageColumn {
        ProfileGroup(
            tag = "voice",
            footer = "${stringResource(R.string.shell_voice_subscription)} ${stringResource(R.string.shell_voice_prompt_help)}",
        ) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) { voiceSettings() }
        }
        ProfileGroup(title = stringResource(R.string.shell_voice_chinese_characters), tag = "voice-chinese") {
            ProfileChoices(
                listOf(
                    ChineseScript.Auto to stringResource(R.string.shell_voice_chinese_auto),
                    ChineseScript.Simplified to stringResource(R.string.shell_voice_chinese_simplified),
                    ChineseScript.Traditional to stringResource(R.string.shell_voice_chinese_traditional),
                ),
                selected = script,
                tag = { "voice-chinese-${it.name.lowercase()}" },
            ) { picked -> runCatching { settings.chineseScript = picked }.onSuccess { script = picked } }
        }
    }
}

/** iOS Data sharing page: the usage-data switch, the privacy policy and withdrawing AI consent. */
@Composable
internal fun DataSharingContent(
    canWithdraw: Boolean,
    consentBusy: Boolean,
    consentError: String?,
    onPrivacy: () -> Unit,
    onWithdraw: () -> Unit,
    privacySettings: (@Composable () -> Unit)?,
) {
    ProfilePageColumn {
        ProfileGroup(
            tag = "data-sharing",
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
    }
}

@Composable
private fun ProfileGroup(title: String? = null, footer: String? = null, tag: String = title.orEmpty(), content: @Composable ColumnScope.() -> Unit) {
    Column {
        // A page's only group has no header: the page title already names it, as on iOS.
        if (title != null) Text(
            title,
            // SwiftUI inset-grouped section headers have a 40pt cell at the default text size.
            modifier = Modifier.testTag("profile-header-$title").fillMaxWidth().heightIn(min = 40.dp).wrapContentHeight()
                .padding(horizontal = 16.dp, vertical = 6.dp),
            style = MaterialTheme.typography.bodyLarge.copy(fontSize = 17.sp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Surface(modifier = Modifier.fillMaxWidth().testTag("profile-group-$tag"), shape = CardShape, color = MaterialTheme.colorScheme.surface) {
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
    modifier: Modifier = Modifier,
    /** In place of [icon]: a 24dp mark, such as a team's avatar, whose label lines up with the icon rows'. */
    leading: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    NuphosTextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().heightIn(min = RowMinHeight),
        shape = RoundedCornerShape(0.dp),
        colors = androidx.compose.material3.ButtonDefaults.textButtonColors(
            contentColor = if (destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (leading != null) Box(Modifier.padding(end = 16.dp).size(24.dp), contentAlignment = Alignment.Center) { leading() }
            else if (icon != null) Icon(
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

/** iOS's `TeamDetailView`: the team's avatar and name, then Team members; the team key is under it. */
@Composable
private fun TeamDetailContent(team: ai.nuphos.android.model.Team, onMembers: (() -> Unit)?, onTeamKey: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 16.dp)
            .testTag("team-detail"),
        verticalArrangement = Arrangement.spacedBy(17.dp),
    ) {
        Surface(shape = CardShape, color = MaterialTheme.colorScheme.surface) {
            Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(horizontal = 16.dp, vertical = 8.dp).testTag("team-detail-header"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TeamAvatar(team, 36.dp)
                Text(team.name, style = MaterialTheme.typography.bodyLarge, maxLines = 2,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            }
        }
        Surface(shape = CardShape, color = MaterialTheme.colorScheme.surface) {
            Column {
                if (onMembers != null) {
                    ProfileAction(stringResource(R.string.members_title), icon = R.drawable.home_lucide_users, onClick = onMembers,
                        modifier = Modifier.testTag("team-members"))
                    ProfileDivider()
                }
                ProfileAction(stringResource(R.string.team_key_title), icon = R.drawable.composer_lucide_key_round, onClick = onTeamKey,
                    modifier = Modifier.testTag("team-key"))
            }
        }
    }
}
