import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { personalCredentialsChanged } from '../../lib/query/account'
import { refreshMcpServers } from '../../lib/query/mcp-servers'
import { isTeamScoped } from '../../types'

import {
  customMcpCallbackFailureReason,
  customMcpRegistrationToast,
  customMcpSignInFailureReason,
} from './customMcpSignInError'

import type { PersonalCredentialDeepLinkPayload, PersonalCredentialProvider } from '../../types'

/** Fired after the main process claims an OAuth grant, for what waits on a sign-in in the browser.
 *  Views that show the credentials read them again through `personalCredentialsChanged`. */
export const PERSONAL_CREDENTIALS_CHANGED = 'personal-credentials:changed'
export const CUSTOM_MCP_OAUTH_CHANGED = 'custom-mcp-oauth:changed'

const NAMES: Record<PersonalCredentialProvider, string> = {
  github: 'GitHub',
  linear: 'Linear',
  gmail: 'Gmail',
  'google-drive': 'Google Drive',
  'google-calendar': 'Google Calendar',
  'google-sheets': 'Google Sheets',
  'google-docs': 'Google Docs',
  'google-slides': 'Google Slides',
  outlook: 'Outlook',
  'outlook-calendar': 'Outlook Calendar',
  onedrive: 'OneDrive',
  'microsoft-teams': 'Microsoft Teams',
  robinhood: 'Robinhood',
}

export function nameOf(provider: PersonalCredentialProvider): string {
  return NAMES[provider]
}

/**
 * Starts signing in to the member's own account in the browser; a failure says why.
 * Resolves whether the browser was opened, so a caller waiting for the deep link
 * knows when none will come.
 */
export async function connectPersonalCredential(
  provider: PersonalCredentialProvider,
  teamId: string | undefined,
): Promise<boolean> {
  try {
    const { authorizeUrl } = await api.atlasStartPersonalCredential(
      provider,
      isTeamScoped(provider) ? teamId : undefined,
    )

    await api.appOpenExternal(authorizeUrl)

    return true
  } catch (err) {
    if (parseAtlasError(err).code === 'personal_credential_not_configured') {
      toast.error(
        t('Could not connect {name}', { name: nameOf(provider) }),
        t('Not configured on this server yet'),
      )
    } else {
      toast.apiError(t('Could not connect {name}', { name: nameOf(provider) }), err)
    }

    return false
  }
}

/** The personal entries the Connectors page lists, with the words people search them by. */
export type PersonalConnector = {
  provider: PersonalCredentialProvider
  summary: string
  keywords: string
}

export const PERSONAL_CONNECTORS: PersonalConnector[] = [
  {
    provider: 'github',
    summary: t('Commits, PRs and comments authored by you.'),
    keywords: 'git',
  },
  { provider: 'linear', summary: t('Issues and comments authored by you.'), keywords: '' },
  {
    provider: 'gmail',
    summary: t('Read, draft and send your mail.'),
    keywords: 'google mail email inbox',
  },
  {
    provider: 'google-drive',
    summary: t('Find, read and save your own files.'),
    keywords: 'google docs sheets files',
  },
  {
    provider: 'google-calendar',
    summary: t('Check your schedule and set up events.'),
    keywords: 'google calendar events meetings schedule',
  },
  {
    provider: 'google-sheets',
    summary: t('Read and edit your spreadsheets.'),
    keywords: 'google sheets spreadsheets excel csv',
  },
  {
    provider: 'google-docs',
    summary: t('Read and edit your documents.'),
    keywords: 'google docs documents word',
  },
  {
    provider: 'google-slides',
    summary: t('Read and edit your presentations.'),
    keywords: 'google slides presentations powerpoint deck',
  },
  {
    provider: 'outlook',
    summary: t('Read, draft and send your Outlook mail.'),
    keywords: 'microsoft 365 office mail email inbox hotmail',
  },
  {
    provider: 'outlook-calendar',
    summary: t('Check your Outlook schedule and set up events.'),
    keywords: 'microsoft 365 office outlook calendar events meetings schedule',
  },
  {
    provider: 'onedrive',
    summary: t('Find, read and save your own OneDrive files.'),
    keywords: 'microsoft 365 office onedrive sharepoint word excel files',
  },
  {
    provider: 'microsoft-teams',
    summary: t('Read and post your chats and channel messages. Work or school account.'),
    keywords: 'microsoft 365 office teams chat channel meetings',
  },
  {
    provider: 'robinhood',
    summary: t('Read your holdings and trade in a separate MCP account. Only you can use it.'),
    keywords: 'stocks trading brokerage portfolio equities options crypto mcp',
  },
]

/**
 * Explicit opt-in gate for the Robinhood personal connector (off by default everywhere,
 * including local dev builds, until VITE_ROBINHOOD_MCP_ENABLED=true is set).
 */
export function isRobinhoodConnectorEnabled(
  env: Record<string, unknown> = import.meta.env,
): boolean {
  return env.VITE_ROBINHOOD_MCP_ENABLED === 'true'
}

function toastSignInFailure(err: unknown, reason: string | undefined): void {
  const title = t("Sign-in didn't finish. Try again.")
  const registration = customMcpRegistrationToast(err)

  if (registration) {
    const { description, redirectUri } = registration

    toast.error(title, description, {
      action: { label: t('Copy redirect URL'), onClick: () => void copyRedirectUrl(redirectUri) },
    })
  } else if (reason) toast.error(title, reason)
  else toast.apiError(title, err)
}

async function copyRedirectUrl(redirectUri: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(redirectUri)
    toast.success(t('Copied'))
  } catch {
    toast.error(t('Could not copy'), t('Clipboard was blocked.'))
  }
}

/** Starts browser sign-in for a team's OAuth custom MCP server. */
export type CustomMcpSignInResult =
  | { ok: true }
  | {
      ok: false
      code?: string
      reason?: string
      registration?: { description: string; redirectUri: string }
    }

export async function connectCustomMcpServer(
  teamId: string,
  serverId: string,
  options?: { silent?: boolean; cancelled?: () => boolean },
): Promise<CustomMcpSignInResult> {
  try {
    const { authorizeUrl } = await api.atlasStartMcpServerOAuth(teamId, serverId)

    // Whoever stopped waiting does not want a browser window a few seconds later.
    if (!options?.cancelled?.()) await api.appOpenExternal(authorizeUrl)

    return { ok: true }
  } catch (err) {
    const reason = customMcpSignInFailureReason(err)

    if (!options?.silent) toastSignInFailure(err, reason)

    return {
      ok: false,
      code: parseAtlasError(err).code,
      reason,
      registration: customMcpRegistrationToast(err),
    }
  }
}

/** Global handler for the claimed nuphos://personal-credential deep link. */
export function announcePersonalCredential(payload: PersonalCredentialDeepLinkPayload) {
  const { provider, login, error, reason, teamId } = payload

  if (provider === 'custom-mcp') {
    const event = new CustomEvent<PersonalCredentialDeepLinkPayload>(CUSTOM_MCP_OAUTH_CHANGED, {
      detail: payload,
      cancelable: true,
    })

    window.dispatchEvent(event)
    if (error) {
      if (!event.defaultPrevented) {
        toast.error(
          t("Sign-in didn't finish. Try again."),
          customMcpCallbackFailureReason(error, reason),
        )
      }

      return
    }
    if (teamId) refreshMcpServers(teamId)
    window.dispatchEvent(new Event(PERSONAL_CREDENTIALS_CHANGED))

    return
  }
  const name = nameOf(provider)

  if (login) {
    toast.success(t('Connected {name} as {login}', { name, login }))
  } else if (error === 'oauth_not_ready') {
    toast.error(
      t('Couldn’t connect {name}', { name }),
      t('This link expired or was started from another account.'),
    )
  } else {
    toast.error(t('Couldn’t connect {name}', { name }), reason ?? t('Please try again.'))
  }
  window.dispatchEvent(new Event(PERSONAL_CREDENTIALS_CHANGED))
  void personalCredentialsChanged()
}

/** The personal entries a search keeps; every term has to match, as in the team catalog. */
export function matchingPersonalConnectors(
  terms: string[],
  robinhoodEnabled = isRobinhoodConnectorEnabled(),
) {
  return PERSONAL_CONNECTORS.filter(({ provider, summary, keywords }) => {
    if (provider === 'robinhood' && !robinhoodEnabled) return false
    const haystack = `${nameOf(provider)} ${summary} ${provider} personal ${keywords}`.toLowerCase()

    return terms.every((term) => haystack.includes(term))
  })
}
