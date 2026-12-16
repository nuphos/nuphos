import { agentApi } from './api/agent-api.ts'
import { appApi } from './api/app-api.ts'
import { awsApi } from './api/aws-api.ts'
import { bindingAccessApi } from './api/binding-access-api.ts'
import { browserExtensionsApi } from './api/browser-extensions-api.ts'
import { channelsApi } from './api/channels-api.ts'
import { cloudflareApi } from './api/cloudflare-api.ts'
import { cloudflarePagesApi } from './api/cloudflare-pages-api.ts'
import { databaseApi } from './api/database-api.ts'
import { deviceApi } from './api/device-api.ts'
import {
  isAccountGone,
  isNetworkError,
  isNotFound,
  isSessionRejected,
  parseAtlasError,
} from './api/errors.ts'
import { gcpClustersApi } from './api/gcp-clusters-api.ts'
import { gitApi } from './api/git-api.ts'
import { instructionsApi } from './api/instructions-api.ts'
import { integrationsApi } from './api/integrations-api.ts'
import { k8sApi } from './api/k8s-api.ts'
import { mcpServersApi } from './api/mcp-servers-api.ts'
import { monidApi } from './api/monid-api.ts'
import { monitoringApi } from './api/monitoring-api.ts'
import { figmaApi } from './api/figma-api.ts'
import { supabaseApi } from './api/supabase-api.ts'
import { vercelApi } from './api/vercel-api.ts'
import { canvaApi } from './api/canva-api.ts'
import { plaudApi } from './api/plaud-api.ts'
import { posthogApi } from './api/posthog-api.ts'
import { providerAccessApi } from './api/provider-access-api.ts'
import { shellApi } from './api/shell-api.ts'
import { teamBoardsApi } from './api/team-boards-api.ts'
import { teamApi } from './api/team-api.ts'
import { vaultApi } from './api/vault-api.ts'
import { webhooksApi } from './api/webhooks-api.ts'
import { reportFrontendError } from './lib/frontendErrorReporter.ts'
import { instrumentApi } from './lib/instrumentApi.ts'
import { withStepUp } from './lib/stepUp.ts'

import type { WindowPointHudApi } from './api/app-types.ts'
import type { WindowAgentApi } from './api/window-agent.ts'
import type { WindowAppApi } from './api/window-app.ts'
import type { WindowAwsApi } from './api/window-aws.ts'
import type { WindowBindingAccessApi } from './api/window-binding-access.ts'
import type { WindowBrowserExtensionsApi } from './api/window-browser-extensions.ts'
import type { WindowChannelsApi } from './api/window-channels.ts'
import type { WindowCloudflarePagesApi } from './api/window-cloudflare-pages.ts'
import type { WindowCloudflareApi } from './api/window-cloudflare.ts'
import type { WindowDatabaseApi } from './api/window-database.ts'
import type { WindowDeviceApi } from './api/window-device.ts'
import type { WindowGcpClustersApi } from './api/window-gcp-clusters.ts'
import type { WindowGitApi } from './api/window-git.ts'
import type { WindowInstructionsApi } from './api/window-instructions.ts'
import type { WindowIntegrationsApi } from './api/window-integrations.ts'
import type { WindowK8sApi } from './api/window-k8s.ts'
import type { WindowMcpServersApi } from './api/window-mcp-servers.ts'
import type { WindowMonidApi } from './api/window-monid.ts'
import type { WindowMonitoringApi } from './api/window-monitoring.ts'
import type { WindowFigmaApi } from './api/window-figma.ts'
import type { WindowSupabaseApi } from './api/window-supabase.ts'
import type { WindowVercelApi } from './api/window-vercel.ts'
import type { WindowCanvaApi } from './api/window-canva.ts'
import type { WindowPlaudApi } from './api/window-plaud.ts'
import type { WindowPosthogApi } from './api/window-posthog.ts'
import type { WindowProviderAccessApi } from './api/window-provider-access.ts'
import type { WindowSessionAccessApi } from './api/window-session-access.ts'
import type { WindowShellApi } from './api/window-shell.ts'
import type { WindowTeamBoardsApi } from './api/window-team-boards.ts'
import type { WindowTeamApi } from './api/window-team.ts'
import type { WindowVaultApi } from './api/window-vault.ts'
import type { WindowVoiceCallApi } from './api/window-voice-call.ts'
import type { WindowWebhooksApi } from './api/window-webhooks.ts'

export * from './api/agent-audit-types.ts'
export * from './api/agent-trigger-types.ts'
export * from './api/agent-types.ts'
export * from './api/app-types.ts'
export * from './api/device-types.ts'
export * from './api/errors.ts'
export * from './api/plan-types.ts'
export * from './api/team-board-types.ts'
export * from './api/watch-types.ts'

declare global {
  // Augmenting the DOM's `Window` is declaration merging, which only interfaces
  // do — a type alias here is a redeclaration error, and the rule ships no
  // autofix for this shape for that reason.
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface Window {
    api: WindowK8sApi &
      WindowAppApi &
      WindowPointHudApi &
      WindowTeamApi &
      WindowTeamBoardsApi &
      WindowCloudflareApi &
      WindowCloudflarePagesApi &
      WindowProviderAccessApi &
      WindowDatabaseApi &
      WindowMonitoringApi &
      WindowIntegrationsApi &
      WindowMonidApi &
      WindowPosthogApi &
      WindowPlaudApi &
      WindowFigmaApi &
      WindowSupabaseApi &
      WindowVercelApi &
      WindowCanvaApi &
      WindowBindingAccessApi &
      WindowSessionAccessApi &
      WindowChannelsApi &
      WindowAwsApi &
      WindowGcpClustersApi &
      WindowGitApi &
      WindowAgentApi &
      WindowShellApi &
      WindowInstructionsApi &
      WindowWebhooksApi &
      WindowMcpServersApi &
      WindowDeviceApi &
      WindowBrowserExtensionsApi &
      WindowVaultApi &
      WindowVoiceCallApi
  }
}

const rawApi = {
  ...k8sApi,
  ...appApi,
  ...teamApi,
  ...teamBoardsApi,
  ...cloudflareApi,
  ...cloudflarePagesApi,
  ...providerAccessApi,
  ...databaseApi,
  ...monitoringApi,
  ...integrationsApi,
  ...monidApi,
  ...posthogApi,
  ...plaudApi,
  ...figmaApi,
  ...supabaseApi,
  ...vercelApi,
  ...canvaApi,
  ...bindingAccessApi,
  ...awsApi,
  ...gcpClustersApi,
  ...gitApi,
  ...agentApi,
  ...channelsApi,
  ...shellApi,
  ...instructionsApi,
  ...webhooksApi,
  ...mcpServersApi,
  ...deviceApi,
  ...browserExtensionsApi,
  ...vaultApi,
}

let sessionRejected: (() => void) | null = null

/** Called once when any API call reports that the stored session is no longer
 * accepted (expired or revoked). The app checks the sign-in and signs out if it
 * ended, or registers again if it did not. */
export function onSessionRejected(handler: (() => void) | null): void {
  sessionRejected = handler
}

let forbidden: (() => void) | null = null

/** Called on every API call refused with `forbidden`. A team that removed this
 * account answers its polls that way and tells it nothing else. */
export function onForbidden(handler: (() => void) | null): void {
  forbidden = handler
}

export const api = instrumentApi(
  // A call refused for want of a recent code asks for one and runs again.
  withStepUp(rawApi),
  (operation, error) => {
    // Offline, asleep, or backend unreachable: the user's connectivity, not an
    // app defect. Every poll would report it again, so it never reaches Error
    // Tracking; backend availability is watched server-side. A request cut off
    // by a sign-out or account switch is not a failure either.
    if (isNetworkError(error) || isAccountGone(error)) return
    if (isSessionRejected(error)) {
      const handler = sessionRejected

      sessionRejected = null
      handler?.()

      return
    }
    const parsed = parseAtlasError(error)

    if (parsed.code === 'forbidden') forbidden?.()

    // A file transfer is deleted a day after upload, so every view of an older
    // message resolves a group that is gone; its callers show it as expired.
    if (parsed.code === 'transfer_not_found' || parsed.code === 'transfer_expired') return
    // A chat keeps the card of a Trigger deleted since, and the card re-reads it
    // on every focus and shows it as removed.
    if (operation === 'agentGetTrigger' && isNotFound(error)) return
    // A chip for a pull request the team's GitHub App cannot read re-reads it
    // every minute and still links to it.
    if (parsed.code === 'pull_forbidden' || parsed.code === 'pull_not_found') return

    reportFrontendError(
      {
        source: 'api',
        phase: operation,
        message: parsed.message,
        errorCode: parsed.code ?? null,
        apiOperation: operation,
      },
      error,
    )
  },
  {
    stallAfterMs: 30_000,
    observeStall: (operation, elapsedMs, error) => {
      // A call that ends offline is the user's connectivity, like the failure
      // itself; sign-in waits on the user in the browser, so its time is not ours.
      if (operation === 'authLogin' || isNetworkError(error)) return
      reportFrontendError({
        source: 'api',
        phase: `${operation}_stalled`,
        message: `${operation} was slow to settle.`,
        apiOperation: operation,
        elapsedMs,
      })
    },
  },
)
