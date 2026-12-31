import { ipcRenderer } from 'electron'

export const supabaseApi = {
  atlasListSupabaseIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listSupabaseIntegrations', teamId),
  atlasStartSupabaseOAuth: (teamId: string) =>
    ipcRenderer.invoke('atlas:startSupabaseOAuth', teamId),
  atlasCancelSupabaseOAuth: (teamId: string) =>
    ipcRenderer.invoke('atlas:cancelSupabaseOAuth', teamId),
  atlasUnbindSupabaseIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindSupabaseIntegration', teamId, integrationId),
}
