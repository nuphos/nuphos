import { NAMES } from '@/lib/personal-credentials/exchange'
import { isMicrosoftProvider } from '@/lib/personal-credentials/microsoft'

import type { PersonalCredentialProvider } from '@/models/personal-credentials'

type SetupScript = {
  /** Arguments after `$TEAM <id>`. */
  extraArgs?: string
  /** Shell to run after the script, e.g. sourcing the env file it wrote. */
  after?: string
  /** The script prints exports instead of writing a file. */
  sourced?: boolean
  note?: string
}

const SETUP_SCRIPTS: Record<string, SetupScript> = {
  linode: {},
  hetzner: {},
  cloudflare: {},
  tencent: { extraArgs: '[region]' },
  aliyun: { extraArgs: '[region]' },
  volcengine: { extraArgs: '[region]', after: 'source ~/.volc/credentials.env' },
  azure: { sourced: true },
  huawei: {
    extraArgs: '[region]',
    after: 'source ~/.huawei/credentials.env',
    note: 'call APIs with skills/huawei/scripts/hw-api.py (there is no Huawei CLI)',
  },
  asana: { after: 'source ~/.asana/nuphos.env' },
  sentry: { after: 'source ~/.sentry/nuphos.env' },
  posthog: { after: 'source ~/.posthog/nuphos.env' },
  plaud: { after: 'source ~/.plaud/nuphos.env' },
}

export function setupHint(skill: string, args: string, script: SetupScript = {}): string {
  const run = `bash skills/${skill}/scripts/setup-credentials.sh $TEAM ${args}`
  const command = script.sourced ? `source <(${run})` : run
  const steps = [script.after ? `${command} && ${script.after}` : command, script.note]

  return `Use the ${skill} skill: ${steps.filter(Boolean).join(', then ')}; see skills/${skill}/SKILL.md.`
}

/** The hint for an account vended by `<provider>-accounts/:id/credentials`, if its skill has a setup script. */
export function vendedAccountHint(provider: string, id: string): string | undefined {
  const script = SETUP_SCRIPTS[provider]

  if (!script) return undefined

  return setupHint(provider, [id, script.extraArgs].filter(Boolean).join(' '), script)
}

/** Listing details for a binding whose skill fetches `<collection>/:id/credentials`. */
export function vended<T>(provider: string, collection: string, labelOf: (item: T) => string) {
  return (item: T, id: string) => ({
    label: labelOf(item),
    credentialPath: `${collection}/${id}/credentials`,
    hint: vendedAccountHint(provider, id),
  })
}

function personalSetupHint(provider: PersonalCredentialProvider): string {
  if (provider === 'github') return setupHint('github', 'personal')
  if (provider === 'linear') {
    return setupHint('linear', 'personal', { after: 'source ~/.linear/nuphos.env' })
  }

  if (isMicrosoftProvider(provider)) {
    return "Use the microsoft-365 skill: there is no token, so run tools with `bash skills/microsoft-365/scripts/composio.sh $TEAM <TOOL> '<arguments JSON>'`; see skills/microsoft-365/SKILL.md."
  }

  return setupHint('google-workspace', provider, { after: `source ~/.google/${provider}.env` })
}

/** How the agent lists and sets up one of the member's own Personal Credentials. */
export function personalCredentialDetails(c: {
  id: string
  provider: PersonalCredentialProvider
  login: string
}) {
  if (c.provider === 'robinhood') {
    return {
      label: `${c.login} (your own ${NAMES[c.provider]})`,
      usage:
        'Connected as the robinhood MCP server in this session (no shell token script). Read skills/robinhood/SKILL.md before calling any Robinhood tool, and always request user approval before placing, modifying, or canceling an order.',
    }
  }

  return {
    label: `${c.login} (your own ${NAMES[c.provider]})`,
    credentialPath: `personal-credentials/${c.provider}/token`,
    hint: `${personalSetupHint(c.provider)} This account's connectionId is ${c.id}: pass it when several accounts are connected, and ask which one when the request does not say.`,
  }
}
