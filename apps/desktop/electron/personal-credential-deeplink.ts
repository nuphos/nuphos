import { decideErrorToast, parseAtlasError } from '../src/api/errors.ts'

import type {
  PersonalCredential,
  PersonalCredentialDeepLinkPayload,
  PersonalCredentialDeepLinkProvider,
} from '../src/types/team.ts'

type ClaimResult = Omit<Partial<PersonalCredential>, 'provider'> & {
  provider?: PersonalCredentialDeepLinkProvider
  serverId?: string
  teamId?: string
}

type Complete = (
  provider: PersonalCredentialDeepLinkProvider,
  state: string,
  code: string,
) => Promise<ClaimResult>

// nuphos://personal-credential?provider=…&state=…&code=… (or &error=…). The
// backend only stages the grant; the member who started the flow claims it
// with the one-time code, so the code never leaves the main process.
const PROTOCOL = 'nuphos:'
const HOST = 'personal-credential'
const PROVIDERS: readonly PersonalCredentialDeepLinkProvider[] = [
  'github',
  'linear',
  'gmail',
  'google-drive',
  'google-calendar',
  'google-sheets',
  'google-docs',
  'google-slides',
  'outlook',
  'outlook-calendar',
  'onedrive',
  'microsoft-teams',
  'robinhood',
  'custom-mcp',
]

function parse(rawUrl: string): URL | null {
  try {
    const url = new URL(rawUrl)

    return url.protocol === PROTOCOL && url.hostname === HOST ? url : null
  } catch {
    return null
  }
}

export function isPersonalCredentialUrl(rawUrl: string): boolean {
  return parse(rawUrl) !== null
}

export function personalCredentialProviderOf(
  rawUrl: string,
): PersonalCredentialDeepLinkProvider | null {
  const provider = parse(rawUrl)?.searchParams.get('provider')

  return PROVIDERS.includes(provider as PersonalCredentialDeepLinkProvider)
    ? (provider as PersonalCredentialDeepLinkProvider)
    : null
}

function claimFailure(e: unknown): { error: string; reason?: string } {
  const error = parseAtlasError(e).code ?? 'complete_failed'
  // Only what an error toast may show: the backend's own words.
  const toast = decideErrorToast(e)

  return toast.action === 'show' ? { error, reason: toast.description } : { error }
}

export async function completePersonalCredentialUrl(
  rawUrl: string,
  complete: Complete,
): Promise<PersonalCredentialDeepLinkPayload | null> {
  const provider = personalCredentialProviderOf(rawUrl)
  const params = parse(rawUrl)?.searchParams

  if (!provider || !params) return null
  const error = params.get('error')
  const state = params.get('state')
  const code = params.get('code')
  const serverId = params.get('serverId') ?? undefined
  const serverMeta = provider === 'custom-mcp' && serverId ? { serverId } : {}

  if (error) return { provider, ...serverMeta, error }
  if (!state || !code) return { provider, ...serverMeta, error: 'missing_code' }
  try {
    const credential = await complete(provider, state, code)

    if (provider === 'custom-mcp') {
      const resolvedServerId = credential.serverId ?? serverId

      return {
        provider,
        ...(resolvedServerId ? { serverId: resolvedServerId } : {}),
        ...(credential.teamId ? { teamId: credential.teamId } : {}),
      }
    }

    return { provider, login: credential.login }
  } catch (e) {
    return { provider, ...serverMeta, ...claimFailure(e) }
  }
}
