import { app, BrowserWindow, ipcMain } from 'electron'

import * as agentChatDeepLink from '../agent-chat-deeplink'
import { captureMain } from '../analytics'
import * as appOpenDeepLink from '../app-open-deeplink'
import * as asanaInstall from '../asana-install'
import * as atlas from '../atlas'
import { parseBotTemplateUrl } from '../bot-template-deeplink'
import * as canvaInstall from '../canva-install'
import * as cloudflareInstall from '../cloudflare-install'
import * as discordInstall from '../discord-install'
import * as figmaInstall from '../figma-install'
import * as githubInstall from '../github-install'
import * as gitlabInstall from '../gitlab-install'
import * as jiraInstall from '../jira-install'
import * as linearInstall from '../linear-install'
import * as personalCredentialDeepLink from '../personal-credential-deeplink'
import * as plaudInstall from '../plaud-install'
import * as posthogInstall from '../posthog-install'
import * as sentryInstall from '../sentry-install'
import * as slackInstall from '../slack-install'
import * as supabaseInstall from '../supabase-install'
import * as trelloInstall from '../trello-install'
import * as vercelInstall from '../vercel-install'

import { openInTeamAccount } from './account-for-link'
import { teamOfPath } from './account-for-link-core.ts'
import { createDeepLinkDelivery } from './deep-link-delivery'

import type { DeepLinkTarget } from './deep-link-delivery'

// Every connector's OAuth/app-install return link, with its analytics kind and name.
const CONNECTOR_CALLBACKS = [
  ['github_callback', githubInstall, 'GitHub'],
  ['gitlab_callback', gitlabInstall, 'GitLab'],
  ['cloudflare_callback', cloudflareInstall, 'Cloudflare'],
  ['linear_callback', linearInstall, 'Linear'],
  ['jira_callback', jiraInstall, 'Jira'],
  ['asana_callback', asanaInstall, 'Asana'],
  ['trello_callback', trelloInstall, 'Trello'],
  ['figma_callback', figmaInstall, 'Figma'],
  ['supabase_callback', supabaseInstall, 'Supabase'],
  ['vercel_callback', vercelInstall, 'Vercel'],
  ['canva_callback', canvaInstall, 'Canva'],
  ['sentry_callback', sentryInstall, 'Sentry'],
  ['plaud_callback', plaudInstall, 'Plaud'],
  ['posthog_callback', posthogInstall, 'PostHog'],
  ['slack_callback', slackInstall, 'Slack'],
  ['discord_callback', discordInstall, 'Discord'],
] as const

type DeepLinkWindowHooks = {
  focusedAppWindow: () => BrowserWindow | null
  showMainWindow: () => BrowserWindow
}

let windowHooks: DeepLinkWindowHooks | null = null

export function initDeepLinkWindowHooks(hooks: DeepLinkWindowHooks) {
  windowHooks = hooks
}

function deepLinkTarget(win: BrowserWindow | null | undefined): DeepLinkTarget | null {
  if (!win || win.isDestroyed()) return null

  return {
    isLoading: () => win.webContents.isLoading(),
    send: (channel, envelope) => win.webContents.send(channel, envelope),
  }
}

function fallbackDeepLinkTarget(): DeepLinkTarget | null {
  return deepLinkTarget(windowHooks?.focusedAppWindow() ?? null)
}

export function findDeepLinkInArgv(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (parseBotTemplateUrl(arg)) return arg
    if (CONNECTOR_CALLBACKS.some(([, install]) => install.isCallbackUrl(arg))) return arg
    if (agentChatDeepLink.isAgentChatUrl(arg)) return arg
    if (appOpenDeepLink.isAppOpenUrl(arg)) return arg
    if (personalCredentialDeepLink.isPersonalCredentialUrl(arg)) return arg
  }

  return null
}

// The renderer attaches its deep-link IPC listeners from a React effect long
// after did-finish-load (and only once the user is logged in), so a payload can
// always arrive with nobody listening. Delivery therefore runs on the
// renderer's ack, not on main's guess about who is ready — see
// `deep-link-delivery.ts` for why the old readiness flag lost deep links.
const delivery = createDeepLinkDelivery(fallbackDeepLinkTarget)

export function flushPendingDeepLinks(targetWindow?: BrowserWindow) {
  delivery.flush(deepLinkTarget(targetWindow))
}

// Sent by the preload the moment a deep-link handler is attached — an
// accelerator so a queued payload lands on the next tick instead of waiting out
// the retry interval. It can never block delivery.
ipcMain.on('deep-link:subscriber-ready', (event) => {
  flushPendingDeepLinks(BrowserWindow.fromWebContents(event.sender) ?? undefined)
})

ipcMain.on('deep-link:ack', (_event, deliveryId: unknown) => {
  delivery.ack(deliveryId)
})

// Raising the window is the visible half of following a deep link, so do it
// even when the payload has to wait for a listener. Before `ready` there is no
// window to raise yet; the queue survives until there is.
function queueDeepLink(channel: string, payload: unknown) {
  const win = app.isReady() && windowHooks ? windowHooks.showMainWindow() : null

  delivery.enqueue(channel, payload, deepLinkTarget(win))
}

// Single path for deep links so both delivery routes (open-url on macOS,
// second-instance on Windows/Linux) emit the same event.
export function handleDeepLink(url: string) {
  const template = parseBotTemplateUrl(url)

  if (template) {
    queueDeepLink('deep-link:bot-template', template)

    return
  }
  // macOS hands us http(s) links once the user picks Nuphos as the default
  // browser (the app declares both schemes); the workspace opens them like a
  // link clicked in chat. Checked first: several callback matchers below look
  // only at the host, and a web link must never reach them.
  if (/^https?:\/\//i.test(url)) {
    captureMain('deep_link_opened', { kind: 'web_url' })
    queueDeepLink('deep-link:web-url', url)

    return
  }
  const connector = CONNECTOR_CALLBACKS.find(([, install]) => install.isCallbackUrl(url))

  if (connector) {
    const [kind, install, name] = connector
    const state = new URL(url).searchParams.get('state')

    captureMain('deep_link_opened', { kind })
    // The attempt was cancelled, timed out, or began before a restart: say so
    // instead of dropping the link. queueDeepLink raises the window.
    if (!state || !install.hasPending(state)) {
      // Derive the key from the matched callback, never from URL input. Never reuse its state.
      queueDeepLink('deep-link:connector-stale', { name, provider: kind.replace(/_callback$/, '') })

      return
    }
    // macOS delivers open-url without raising a window; Windows/Linux raise it
    // in second-instance. Do it here so "Open Nuphos" visibly lands either way.
    if (app.isReady()) windowHooks?.showMainWindow()
    void install.handleCallback(url)

    return
  }
  if (agentChatDeepLink.isAgentChatUrl(url)) {
    const payload = agentChatDeepLink.parseAgentChatUrl(url)

    if (!payload) return
    captureMain('deep_link_opened', {
      kind: 'agent_chat',
      file_count: payload.files.length,
      source: payload.source,
      has_team_id: Boolean(payload.teamId),
    })
    // A link to a team another signed-in account is in opens as that account.
    void openInTeamAccount(payload.teamId ?? null, () => {
      queueDeepLink('deep-link:agent-chat', payload)

      return delivery.drained()
    })

    return
  }
  if (appOpenDeepLink.isAppOpenUrl(url)) {
    const payload = appOpenDeepLink.parseAppOpenUrl(url)

    if (!payload) return
    const sanitizedPath = payload.path.split(/[?#]/, 1)[0] || '/'

    captureMain('deep_link_opened', {
      kind: 'app_open',
      path: sanitizedPath,
    })
    void openInTeamAccount(teamOfPath(payload.path), () => {
      queueDeepLink('deep-link:app-open', payload)

      return delivery.drained()
    })

    return
  }
  if (personalCredentialDeepLink.isPersonalCredentialUrl(url)) {
    // Only kind and provider: state and code are one-time secrets.
    captureMain('deep_link_opened', {
      kind: 'personal_credential',
      provider: personalCredentialDeepLink.personalCredentialProviderOf(url),
    })
    void personalCredentialDeepLink
      .completePersonalCredentialUrl(url, atlas.completePersonalCredential)
      .then((result) => {
        if (result) queueDeepLink('deep-link:personal-credential', result)
      })
  }
}

/** Opens a new task with the prompt and files in its composer, as an agent-chat link would. */
export function openAgentChat(payload: agentChatDeepLink.AgentChatDeepLinkPayload) {
  queueDeepLink('deep-link:agent-chat', payload)
}

/**
 * Opens a new task with the prompt and files in its composer, as an agent-chat link would.
 * `quiet` leaves the window where it is, for a question asked from another app; a window
 * opens only when there is none.
 */
export function openAgentChat(payload: agentChatDeepLink.AgentChatDeepLinkPayload, quiet = false) {
  if (!quiet) {
    queueDeepLink('deep-link:agent-chat', payload)

    return
  }
  const hooks = app.isReady() ? windowHooks : null
  const win = hooks && (hooks.focusedAppWindow() ?? hooks.showMainWindow())

  delivery.enqueue('deep-link:agent-chat', payload, deepLinkTarget(win))
}

/**
 * Opens a Nuphos page in the workspace, as a `nuphos://open` link would;
 * resolves once the workspace has it.
 */
export function openAppPath(path: string): Promise<void> {
  const payload = appOpenDeepLink.parseAppOpenUrl(`nuphos://open?path=${encodeURIComponent(path)}`)

  if (payload) queueDeepLink('deep-link:app-open', payload)

  return delivery.drained()
}
