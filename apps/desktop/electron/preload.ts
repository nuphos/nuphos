import { contextBridge } from 'electron'

import { agentApi } from './preload-parts/api-agent'
import { appConfigApi } from './preload-parts/api-app-config'
import { awsApi } from './preload-parts/api-aws'
import { bindingAccessApi } from './preload-parts/api-binding-access'
import { browserExtensionsApi } from './preload-parts/api-browser-extensions'
import { channelsApi } from './preload-parts/api-channels'
import { cloudAccountsApi } from './preload-parts/api-cloud-accounts'
import { teamOAuthApi } from './preload-parts/api-team-oauth'
import { cloudOpsApi } from './preload-parts/api-cloud-ops'
import { cloudflareApi } from './preload-parts/api-cloudflare'
import { connectApi } from './preload-parts/api-connect'
import { deviceApi } from './preload-parts/api-device'
import { githubCliApi } from './preload-parts/api-github-cli'
import { instructionsApi } from './preload-parts/api-instructions'
import { integrationsApi } from './preload-parts/api-integrations'
import { k8sAppApi } from './preload-parts/api-k8s-app'
import { localTerminalApi } from './preload-parts/api-local-terminal'
import { figmaApi } from './preload-parts/api-figma'
import { mcpServersApi } from './preload-parts/api-mcp-servers'
import { monidApi } from './preload-parts/api-monid'
import { monitoringApi } from './preload-parts/api-monitoring'
import { supabaseApi } from './preload-parts/api-supabase'
import { whatsappApi } from './preload-parts/api-whatsapp'
import { vercelApi } from './preload-parts/api-vercel'
import { canvaApi } from './preload-parts/api-canva'
import { plaudApi } from './preload-parts/api-plaud'
import { posthogApi } from './preload-parts/api-posthog'
import { sessionAccessApi } from './preload-parts/api-session-access'
import { sidebarGesturesApi } from './preload-parts/api-sidebar-gestures'
import { signInSessionsApi } from './preload-parts/api-sign-in-sessions'
import { teamBoardsApi } from './preload-parts/api-team-boards'
import { teamApi } from './preload-parts/api-team'
import { vaultApi } from './preload-parts/api-vault'
import { voiceApi } from './preload-parts/api-voice'
import { vpsApi } from './preload-parts/api-vps'
import { webhooksApi } from './preload-parts/api-webhooks'
import { windowSessionApi } from './preload-parts/api-window-session'

const api = {
  ...appConfigApi,
  ...localTerminalApi,
  ...k8sAppApi,
  ...teamApi,
  ...teamBoardsApi,
  ...voiceApi,
  ...cloudflareApi,
  ...cloudAccountsApi,
  ...deviceApi,
  ...awsApi,
  ...cloudOpsApi,
  ...monitoringApi,
  ...teamOAuthApi,
  ...githubCliApi,
  ...agentApi,
  ...integrationsApi,
  ...monidApi,
  ...posthogApi,
  ...plaudApi,
  ...figmaApi,
  ...supabaseApi,
  ...whatsappApi,
  ...vercelApi,
  ...canvaApi,
  ...vpsApi,
  ...bindingAccessApi,
  ...sessionAccessApi,
  ...channelsApi,
  ...signInSessionsApi,
  ...windowSessionApi,
  ...sidebarGesturesApi,
  ...connectApi,
  ...instructionsApi,
  ...webhooksApi,
  ...mcpServersApi,
  ...browserExtensionsApi,
  ...vaultApi,
}

contextBridge.exposeInMainWorld('api', api)

export type API = typeof api
