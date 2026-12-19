import { ipcRenderer } from 'electron'

export const teamOAuthApi = {
  atlasStartGithubInstall: (teamId: string) =>
    ipcRenderer.invoke('atlas:startGithubInstall', teamId),
  atlasStartGitlabOAuth: (
    teamId: string,
    hostUrl: string,
    clientId?: string,
    clientSecret?: string,
    scopes?: string[],
  ) =>
    ipcRenderer.invoke('atlas:startGitlabOAuth', teamId, hostUrl, clientId, clientSecret, scopes),
  atlasCancelGitlabOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelGitlabOAuth', teamId),
  atlasStartCloudflareConnect: (teamId: string, scopes?: string[]) =>
    ipcRenderer.invoke('atlas:startCloudflareConnect', teamId, scopes),
  atlasCancelCloudflareConnect: (teamId: string) =>
    ipcRenderer.invoke('atlas:cancelCloudflareConnect', teamId),
  atlasStartLinearOAuth: (teamId: string) => ipcRenderer.invoke('atlas:startLinearOAuth', teamId),
  atlasCancelLinearOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelLinearOAuth', teamId),
  atlasStartJiraOAuth: (teamId: string) => ipcRenderer.invoke('atlas:startJiraOAuth', teamId),
  atlasCancelJiraOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelJiraOAuth', teamId),
  atlasStartAsanaOAuth: (teamId: string) => ipcRenderer.invoke('atlas:startAsanaOAuth', teamId),
  atlasCancelAsanaOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelAsanaOAuth', teamId),
  atlasStartSentryOAuth: (teamId: string, scopes?: string[]) =>
    ipcRenderer.invoke('atlas:startSentryOAuth', teamId, scopes),
  atlasCancelSentryOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelSentryOAuth', teamId),
}
