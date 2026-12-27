import type {
  AgentChatDeepLinkPayload,
  AgentChatSkillId,
  AgentChatSkillTarget,
  AgentFocusSessionPayload,
  AppOpenDeepLinkPayload,
  LocalSessionSource,
  MacPermission,
  PastedAttachmentPayload,
} from './app-types.ts'
import type { SkillScope } from './plan-types.ts'
import type { Diagram } from '../architecture/schema.ts'
import type { DashboardViewRange } from '../dashboards/schema'
import type { DesignOp, DesignPage } from '../design/schema.ts'
import type {
  ChangelogState,
  PersonalCredentialDeepLinkPayload,
  PersonalCredentialProvider,
  SocialProvider,
  UpdaterState,
} from '../types/team.ts'

export const appApi = {
  authUpdateProfile: (input: { name: string; username: string; avatarURL: string }) =>
    window.api.authUpdateProfile(input),
  authAIConsent: () => window.api.authAIConsent(),
  authSetAIConsent: (accepted: boolean) => window.api.authSetAIConsent(accepted),
  appRequestNotifications: () => window.api.appRequestNotifications(),
  appOpenNotificationSettings: () => window.api.appOpenNotificationSettings(),
  appMacPermissions: () => window.api.appMacPermissions(),
  appAskMacPermission: (permission: MacPermission | 'microphone') =>
    window.api.appAskMacPermission(permission),
  appRelaunch: () => window.api.appRelaunch(),
  atlasListPersonalCredentials: () => window.api.atlasListPersonalCredentials(),
  atlasStartPersonalCredential: (provider: PersonalCredentialProvider, teamId?: string) =>
    window.api.atlasStartPersonalCredential(provider, teamId),
  atlasDeletePersonalCredential: (
    provider: PersonalCredentialProvider,
    teamId?: string,
    connectionId?: string,
  ) => window.api.atlasDeletePersonalCredential(provider, teamId, connectionId),
  atlasListSignInSessions: () => window.api.atlasListSignInSessions(),
  atlasSignOutSession: (id: string) => window.api.atlasSignOutSession(id),
  atlasSignOutOtherSessions: () => window.api.atlasSignOutOtherSessions(),
  atlasListConnectedTools: () => window.api.atlasListConnectedTools(),
  atlasDisconnectTool: (id: string) => window.api.atlasDisconnectTool(id),
  authMfaVerify: (mfaToken: string, code: string) => window.api.authMfaVerify(mfaToken, code),
  atlasGetMfaStatus: () => window.api.atlasGetMfaStatus(),
  atlasStartMfaSetup: () => window.api.atlasStartMfaSetup(),
  atlasConfirmMfaSetup: (code: string) => window.api.atlasConfirmMfaSetup(code),
  atlasNewMfaRecoveryCodes: (code: string) => window.api.atlasNewMfaRecoveryCodes(code),
  atlasDisableMfa: (code: string) => window.api.atlasDisableMfa(code),
  atlasReauthMfa: (code: string) => window.api.atlasReauthMfa(code),
  authMfaVerifyPasskey: (mfaToken: string) => window.api.authMfaVerifyPasskey(mfaToken),
  atlasReauthWithPasskey: () => window.api.atlasReauthWithPasskey(),
  atlasAddPasskey: () => window.api.atlasAddPasskey(),
  atlasRemovePasskey: (id: string, code: string) => window.api.atlasRemovePasskey(id, code),
  authUploadAvatar: (image: Uint8Array) => window.api.authUploadAvatar(image),
  authRemoveAvatar: () => window.api.authRemoveAvatar(),
  authStatus: () => window.api.authStatus(),
  authSocialProviders: () => window.api.authSocialProviders(),
  authLogin: (provider: SocialProvider) => window.api.authLogin(provider),
  authLogout: () => window.api.authLogout(),
  authCancel: () => window.api.authCancel(),
  authListAccounts: () => window.api.authListAccounts(),
  authSwitchAccount: (key: string) => window.api.authSwitchAccount(key),
  authSignOutAccount: (key: string) => window.api.authSignOutAccount(key),
  authSignOutAllAccounts: () => window.api.authSignOutAllAccounts(),
  authEmailRequestCode: (email: string) => window.api.authEmailRequestCode(email),
  authEmailVerifyCode: (email: string, code: string) => window.api.authEmailVerifyCode(email, code),
  analyticsIdentify: (userId: string, props?: Record<string, unknown>) =>
    window.api.analyticsIdentify(userId, props),
  analyticsSetTeam: (teamId: string | null) => window.api.analyticsSetTeam(teamId),
  sendDiagnostics: () => window.api.sendDiagnostics(),
  setSendDiagnostics: (send: boolean) => window.api.setSendDiagnostics(send),
  appGetVersion: () => window.api.appGetVersion(),
  appSetApiEndpoint: (url: string | null) => window.api.appSetApiEndpoint(url),
  appGetPlatform: () => window.api.appGetPlatform(),
  appSelectAsciiInputSource: () => window.api.appSelectAsciiInputSource(),
  appSetNativeTheme: (source: 'system' | 'light' | 'dark') => window.api.appSetNativeTheme(source),
  appGetAppIcon: () => window.api.appGetAppIcon(),
  appSetAppIcon: (icon: string) => window.api.appSetAppIcon(icon),
  appSetDockBadge: (count: number) => window.api.appSetDockBadge(count),
  appGetLoginItem: () => window.api.appGetLoginItem(),
  appSetLoginItem: (openAtLogin: boolean) => window.api.appSetLoginItem(openAtLogin),
  onNativeThemeUpdated: (cb: (payload: { shouldUseDarkColors: boolean }) => void) =>
    window.api.onNativeThemeUpdated?.(cb) ?? (() => {}),
  appHideWindow: () => window.api.appHideWindow(),
  listAgentChatSkills: () => window.api.listAgentChatSkills(),
  installAgentChatSkill: (target: AgentChatSkillTarget, skillId: AgentChatSkillId) =>
    window.api.installAgentChatSkill(target, skillId),
  uninstallAgentChatSkill: (target: AgentChatSkillTarget, skillId: AgentChatSkillId) =>
    window.api.uninstallAgentChatSkill(target, skillId),
  openAgentChatSkillsFolder: (target: AgentChatSkillTarget) =>
    window.api.openAgentChatSkillsFolder(target),
  onAgentChatDeepLink: (cb: (payload: AgentChatDeepLinkPayload) => void) =>
    window.api.onAgentChatDeepLink(cb),
  onAppOpenDeepLink: (cb: (payload: AppOpenDeepLinkPayload) => void) =>
    window.api.onAppOpenDeepLink(cb),
  onBotTemplateDeepLink: (cb: (payload: { id: string; version: string }) => void) =>
    window.api.onBotTemplateDeepLink(cb),
  onConnectorStaleDeepLink: (cb: (payload: { name: string; provider?: string }) => void) =>
    window.api.onConnectorStaleDeepLink(cb),
  onWebUrlDeepLink: (cb: (url: string) => void) => window.api.onWebUrlDeepLink(cb),
  onPersonalCredentialDeepLink: (cb: (payload: PersonalCredentialDeepLinkPayload) => void) =>
    window.api.onPersonalCredentialDeepLink(cb),
  onAgentFocusSession: (cb: (payload: AgentFocusSessionPayload) => void) =>
    window.api.onAgentFocusSession(cb),
  selectLocalFile: () => window.api.selectLocalFile(),
  selectLocalFolder: () => window.api.selectLocalFolder(),
  saveTextFile: (defaultPath: string, content: string) =>
    window.api.saveTextFile(defaultPath, content),
  listLocalAgentSessions: (source: LocalSessionSource) => window.api.listLocalAgentSessions(source),
  getPathForFile: (file: File) => window.api.getPathForFile(file),
  savePastedAttachments: (payload: PastedAttachmentPayload) =>
    window.api.savePastedAttachments(payload),
  updaterGetState: () => window.api.updaterGetState(),
  updaterCheck: (manual?: boolean) => window.api.updaterCheck(manual),
  updaterInstall: () => window.api.updaterInstall(),
  updaterGetAutoInstall: () => window.api.updaterGetAutoInstall(),
  updaterSetAutoInstall: (enabled: boolean) => window.api.updaterSetAutoInstall(enabled),
  onUpdaterStatus: (cb: (state: UpdaterState) => void) => window.api.onUpdaterStatus(cb),
  changelogGetState: () => window.api.changelogGetState(),
  onChangelogStatus: (cb: (state: ChangelogState) => void) => window.api.onChangelogStatus(cb),
  atlasListTeams: () => window.api.atlasListTeams(),
  archListDiagrams: (teamId: string) => window.api.archListDiagrams(teamId),
  archGetDiagram: (teamId: string, diagramId: string) =>
    window.api.archGetDiagram(teamId, diagramId),
  archCreateDiagram: (teamId: string, name: string) => window.api.archCreateDiagram(teamId, name),
  archSaveDiagram: (
    teamId: string,
    diagramId: string,
    patch: { name?: string; nodes?: Diagram['nodes']; views?: Diagram['views'] },
  ) => window.api.archSaveDiagram(teamId, diagramId, patch),
  archDeleteDiagram: (teamId: string, diagramId: string) =>
    window.api.archDeleteDiagram(teamId, diagramId),
  designsList: (teamId: string) => window.api.designsList(teamId),
  designsStamp: (teamId: string, designId: string) => window.api.designsStamp(teamId, designId),
  designsGet: (teamId: string, designId: string) => window.api.designsGet(teamId, designId),
  designsCreate: (teamId: string, input: { name?: string; pages?: DesignPage[] }) =>
    window.api.designsCreate(teamId, input),
  boardsCreate: (teamId: string, input: { title: string; html: string }) =>
    window.api.boardsCreate(teamId, input),
  designsReplace: (
    teamId: string,
    designId: string,
    /** Replacing `pages` needs the `updatedAt` last read; a mismatch is a 409. */
    patch: { name?: string; pages?: DesignPage[]; updatedAt?: string },
  ) => window.api.designsReplace(teamId, designId, patch),
  designsApplyOps: (teamId: string, designId: string, ops: DesignOp[]) =>
    window.api.designsApplyOps(teamId, designId, ops),
  designsDelete: (teamId: string, designId: string) => window.api.designsDelete(teamId, designId),
  dashboardsList: (teamId: string) => window.api.dashboardsList(teamId),
  dashboardsFormerMembers: (teamId: string) => window.api.dashboardsFormerMembers(teamId),
  dashboardsCreate: (teamId: string, input: import('../dashboards/schema').CreateDashboardInput) =>
    window.api.dashboardsCreate(teamId, input),
  dashboardsGet: (teamId: string, dashboardId: string, viewRange?: DashboardViewRange) =>
    window.api.dashboardsGet(teamId, dashboardId, viewRange),
  dashboardsUpdate: (
    teamId: string,
    dashboardId: string,
    input: import('../dashboards/schema').UpdateDashboardInput,
  ) => window.api.dashboardsUpdate(teamId, dashboardId, input),
  dashboardsDelete: (teamId: string, dashboardId: string) =>
    window.api.dashboardsDelete(teamId, dashboardId),
  dashboardsRefresh: (
    teamId: string,
    dashboardId: string,
    force?: boolean,
    viewRange?: DashboardViewRange,
  ) => window.api.dashboardsRefresh(teamId, dashboardId, force, viewRange),
  dashboardsCreatePanel: (
    teamId: string,
    dashboardId: string,
    input: import('../dashboards/schema').CreatePanelInput,
  ) => window.api.dashboardsCreatePanel(teamId, dashboardId, input),
  dashboardsUpdatePanel: (
    teamId: string,
    dashboardId: string,
    panelId: string,
    input: import('../dashboards/schema').UpdatePanelInput,
  ) => window.api.dashboardsUpdatePanel(teamId, dashboardId, panelId, input),
  dashboardsDeletePanel: (teamId: string, dashboardId: string, panelId: string) =>
    window.api.dashboardsDeletePanel(teamId, dashboardId, panelId),
  dashboardsExecutePanel: (
    teamId: string,
    dashboardId: string,
    panelId: string,
    force?: boolean,
    viewRange?: DashboardViewRange,
  ) => window.api.dashboardsExecutePanel(teamId, dashboardId, panelId, force, viewRange),
  dashboardsGetAlert: (teamId: string, dashboardId: string, panelId: string) =>
    window.api.dashboardsGetAlert(teamId, dashboardId, panelId),
  dashboardsSaveAlert: (
    teamId: string,
    dashboardId: string,
    panelId: string,
    input: import('../dashboards/schema').DashboardPanelAlertInput,
  ) => window.api.dashboardsSaveAlert(teamId, dashboardId, panelId, input),
  dashboardsDeleteAlert: (teamId: string, dashboardId: string, panelId: string) =>
    window.api.dashboardsDeleteAlert(teamId, dashboardId, panelId),
  teamSkillsGetManifest: (teamId: string, scope?: SkillScope) =>
    window.api.teamSkillsGetManifest(teamId, scope),
  teamSkillsListObjects: (teamId: string, scope?: SkillScope) =>
    window.api.teamSkillsListObjects(teamId, scope),
  teamSkillsGetObject: (teamId: string, key: string, scope?: SkillScope) =>
    window.api.teamSkillsGetObject(teamId, key, scope),
  teamSkillsGetHistory: (teamId: string, name: string, scope?: SkillScope) =>
    window.api.teamSkillsGetHistory(teamId, name, scope),
  teamSkillsPutObject: (
    teamId: string,
    key: string,
    file: { filename: string; bytes: Uint8Array; contentType?: string },
    scope?: SkillScope,
  ) => window.api.teamSkillsPutObject(teamId, key, file, scope),
  teamSkillsListLocal: () => window.api.teamSkillsListLocal(),
  voiceTranscribe: (
    teamId: string,
    file: { filename: string; bytes: Uint8Array; contentType?: string },
    prompt?: string,
  ) => window.api.voiceTranscribe(teamId, file, prompt),
  voiceCallStart: (teamId: string, sessionId: string) =>
    window.api.voiceCallStart(teamId, sessionId),
  voiceCallRenew: (teamId: string, callId: string) => window.api.voiceCallRenew(teamId, callId),
  voiceCallEnd: (teamId: string, callId: string, usage?: Record<string, number>) =>
    window.api.voiceCallEnd(teamId, callId, usage),
  voiceUsage: (teamId: string) => window.api.voiceUsage(teamId),
  localSetupStatus: (teamId: string) => window.api.localSetupStatus(teamId),
  localSetupSync: (teamId: string) => window.api.localSetupSync(teamId),
  localSetupApproveLinks: (
    teamId: string,
    name: string,
    reviewed: { relPath: string; realPath: string }[],
  ) => window.api.localSetupApproveLinks(teamId, name, reviewed),
  localSetupSetAutoSync: (teamId: string, enabled: boolean) =>
    window.api.localSetupSetAutoSync(teamId, enabled),
  localSetupSetFolders: (teamId: string, folders: string[]) =>
    window.api.localSetupSetFolders(teamId, folders),
  localSetupSources: (teamId: string) => window.api.localSetupSources(teamId),
  teamSkillsImportLocal: (
    teamId: string,
    scope: SkillScope | undefined,
    picks: { id: string; reviewed: { relPath: string; realPath: string }[] }[],
  ) => window.api.teamSkillsImportLocal(teamId, scope, picks),
  teamSkillsDeleteObject: (teamId: string, key: string, scope?: SkillScope) =>
    window.api.teamSkillsDeleteObject(teamId, key, scope),
  teamSkillsDeleteSkill: (teamId: string, name: string, scope?: SkillScope) =>
    window.api.teamSkillsDeleteSkill(teamId, name, scope),
  teamSkillsPromote: (teamId: string, name: string) => window.api.teamSkillsPromote(teamId, name),
  teamSkillsGithubUpdates: (teamId: string, scope?: SkillScope) =>
    window.api.teamSkillsGithubUpdates(teamId, scope),
  teamSkillsGithubUpdate: (
    teamId: string,
    input: { names: string[]; overwriteEdited: string[]; commits: Record<string, string> },
    scope?: SkillScope,
  ) => window.api.teamSkillsGithubUpdate(teamId, input, scope),
  teamSkillsGithubPreview: (teamId: string, source: string, scope?: SkillScope) =>
    window.api.teamSkillsGithubPreview(teamId, source, scope),
  teamSkillsGithubInstall: (
    teamId: string,
    input: { source: string; commitSha: string; names: string[] },
    scope?: SkillScope,
  ) => window.api.teamSkillsGithubInstall(teamId, input, scope),
}
