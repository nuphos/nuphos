import { useEffect, useState } from 'react'

import { api } from '../../api'
import { locale, t } from '../../i18n'
import { BindAsanaDialog } from '../../views/BindAsanaDialog'
import { BindGithubDialog } from '../../views/BindGithubDialog'
import { BindJiraDialog } from '../../views/BindJiraDialog'
import { BindLinearDialog } from '../../views/BindLinearDialog'
import { BindPlaudDialog } from '../../views/BindPlaudDialog'
import { BindSentryDialog } from '../../views/BindSentryDialog'
import { BindTrelloDialog } from '../../views/BindTrelloDialog'
import {
  PERSONAL_CREDENTIALS_CHANGED,
  connectPersonalCredential,
} from '../../views/settings/personalCredentials'
import { storedConversationCredentialAccess } from '../agent/panel/conversationCredentialAccess'
import { normalizeCredentialOptions } from '../agent/panel/credentialAccess'
import { toast } from '../ui/toast'

import {
  readOnboardingConnectors,
  rememberOnboardingConnectors,
  tryPrompt,
} from './onboardingConnectors'

import type { OnboardingConnectorName } from './onboardingConnectors'
import type { AgentCredentialOptions } from '../../api'
import type { PersonalCredentialProvider } from '../../types'
import type { ComponentType } from 'react'

type BindDialog = ComponentType<{
  open: boolean
  teamId: string
  onClose: () => void
  onBound: () => void
}>

type Choice = { id: string; label: string }

type Field =
  | 'linearWorkspaceIds'
  | 'jiraSiteIds'
  | 'asanaAccountIds'
  | 'trelloIntegrationIds'
  | 'plaudAccountIds'
  | 'githubInstallationIds'
  | 'sentryAccountIds'
  | 'personalCredentialIds'

/**
 * How each tool is connected: a team connector through its bind dialog, or the
 * member's own Google account (`personal`), signed in to in the browser as on the
 * Connectors page and selected by its provider name.
 */
type ConnectorFlow = {
  field: Field
  choices: (options: AgentCredentialOptions) => Choice[]
} & (
  | { dialog: BindDialog; personal?: never }
  | { dialog?: never; personal: PersonalCredentialProvider }
)

function personal(provider: PersonalCredentialProvider): ConnectorFlow {
  return {
    personal: provider,
    field: 'personalCredentialIds',
    choices: (o) =>
      o.personalCredentials
        .filter((own) => own.provider === provider)
        .map((own) => ({ id: own.provider, label: own.login })),
  }
}

const connectors: Record<OnboardingConnectorName, ConnectorFlow> = {
  Gmail: personal('gmail'),
  'Google Drive': personal('google-drive'),
  'Google Calendar': personal('google-calendar'),
  'Google Sheets': personal('google-sheets'),
  'Google Docs': personal('google-docs'),
  'Google Slides': personal('google-slides'),
  Linear: {
    dialog: BindLinearDialog,
    field: 'linearWorkspaceIds',
    choices: (o) =>
      o.linearWorkspaces.map((i) => ({ id: i.workspaceId, label: i.workspaceName || i.label })),
  },
  Jira: {
    dialog: BindJiraDialog,
    field: 'jiraSiteIds',
    choices: (o) => o.jiraSites.map((i) => ({ id: i.siteId, label: i.label })),
  },
  Asana: {
    dialog: BindAsanaDialog,
    field: 'asanaAccountIds',
    choices: (o) => o.asanaAccounts.map((i) => ({ id: i.accountId, label: i.label })),
  },
  Trello: {
    dialog: BindTrelloDialog,
    field: 'trelloIntegrationIds',
    choices: (o) => o.trelloIntegrations.map((i) => ({ id: i.integrationId, label: i.label })),
  },
  Plaud: {
    dialog: BindPlaudDialog,
    field: 'plaudAccountIds',
    choices: (o) => o.plaudAccounts.map((i) => ({ id: i.bindingId, label: i.label })),
  },
  GitHub: {
    dialog: BindGithubDialog,
    field: 'githubInstallationIds',
    choices: (o) =>
      o.githubInstallations.map((i) => ({ id: i.installationId, label: i.accountLogin })),
  },
  Sentry: {
    dialog: BindSentryDialog,
    field: 'sentryAccountIds',
    choices: (o) => o.sentryAccounts.map((i) => ({ id: i.accountId, label: i.label })),
  },
}

function buttonLabel(name: OnboardingConnectorName, connecting: boolean, connected: boolean) {
  if (connecting) return t('Connecting…')

  return connected ? t('Try {name}', { name }) : t('Connect {name}', { name })
}

/**
 * The buttons under a new Bot's first chat: connect each tool its owner picked
 * during onboarding with the same flow as Connectors, give the Bot access, then
 * offer a first small task. They float above the composer on the sheet's own
 * color, and the chat keeps their height as bottom room (`data-composer-overlay`),
 * so the newest post stays whole above them.
 */
export function OnboardingConnectorActions({
  teamId,
  channelId,
  bot,
  send,
}: {
  teamId: string
  channelId: string
  bot: string
  send: (text: string, filePaths: string[]) => unknown
}) {
  const [names, setNames] = useState(() => readOnboardingConnectors(channelId))
  const [connected, setConnected] = useState<OnboardingConnectorName[]>([])
  const [active, setActive] = useState<OnboardingConnectorName>()
  const [binding, setBinding] = useState<OnboardingConnectorName>()
  const [choosing, setChoosing] = useState<{ name: OnboardingConnectorName; choices: Choice[] }>()
  // Own-account sign-ins open in the browser: their deep link announces each one. A sign-in
  // left unfinished sends none, so its button stays pressable and pressing it starts over.
  const [signingIn, setSigningIn] = useState<OnboardingConnectorName[]>([])

  useEffect(() => {
    if (!signingIn.length) return
    const done = () => {
      for (const name of signingIn) {
        void bound(name)
      }
    }

    window.addEventListener(PERSONAL_CREDENTIALS_CHANGED, done)

    return () => window.removeEventListener(PERSONAL_CREDENTIALS_CHANGED, done)
    // bound reads only state setters and props that do not change while signing in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signingIn])

  if (!names.length) return null

  async function choicesFor(name: OnboardingConnectorName) {
    return connectors[name].choices(
      normalizeCredentialOptions(await api.agentGetCredentialOptions(teamId)),
    )
  }

  async function connect(name: OnboardingConnectorName) {
    setActive(name)
    try {
      const choices = await choicesFor(name)

      const own = connectors[name].personal

      if (choices.length === 0 && own) {
        // Waits for the deep link while the browser is open; without one, nothing is granted.
        setSigningIn((list) => (list.includes(name) ? list : [...list, name]))
        if (!(await connectPersonalCredential(own, teamId)))
          setSigningIn((list) => list.filter((item) => item !== name))
      } else if (choices.length === 0) setBinding(name)
      else if (choices.length === 1) await grant(name, choices[0].id)
      else setChoosing({ name, choices })
    } catch (err) {
      toast.apiError(t('Could not connect {name}', { name }), err)
    } finally {
      setActive(undefined)
    }
  }

  async function bound(name: OnboardingConnectorName) {
    setActive(name)
    try {
      const choices = await choicesFor(name)

      if (choices.length === 1) await grant(name, choices[0].id)
      else if (choices.length > 1) setChoosing({ name, choices })
    } catch (err) {
      toast.apiError(t('Could not connect {name}', { name }), err)
    } finally {
      setActive(undefined)
    }
  }

  async function grant(name: OnboardingConnectorName, id: string) {
    const [options, detail] = await Promise.all([
      api.agentGetCredentialOptions(teamId),
      api.agentGetConversation(bot, teamId, { tail: 1, runtimeState: 'omit' }),
    ])
    const current = storedConversationCredentialAccess(
      detail.credentialAccess ?? null,
      normalizeCredentialOptions(options),
    )
    const field = connectors[name].field

    const granted: readonly string[] = current[field] ?? []

    if (!granted.includes(id)) {
      await api.agentUpdateConversationCredentials({
        sessionId: bot,
        teamId,
        credentialAccess: { ...current, [field]: [...granted, id] },
      })
    }
    setConnected((list) => [...list, name])
    setSigningIn((list) => list.filter((item) => item !== name))
  }

  function tryConnector(name: OnboardingConnectorName) {
    const rest = names.filter((item) => item !== name)

    rememberOnboardingConnectors(channelId, rest)
    setNames(rest)
    send(tryPrompt(name, locale), [])
  }

  const Dialog = binding ? connectors[binding].dialog : undefined

  return (
    <div data-composer-overlay="" className="mb-2 flex flex-wrap gap-2">
      {choosing
        ? choosing.choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              disabled={Boolean(active)}
              className="rounded-full border border-main bg-surface-sheet px-3 py-1 text-xs text-main transition-colors hover:bg-[linear-gradient(var(--color-state-hover),var(--color-state-hover))] disabled:opacity-50"
              onClick={() => {
                const { name } = choosing

                setChoosing(undefined)
                setActive(name)
                grant(name, choice.id)
                  .catch((err: unknown) =>
                    toast.apiError(t('Could not connect {name}', { name }), err),
                  )
                  .finally(() => setActive(undefined))
              }}
            >
              {choosing.name} · {choice.label}
            </button>
          ))
        : names.map((name) => (
            <button
              key={name}
              type="button"
              disabled={active === name}
              className="rounded-full border border-main bg-surface-sheet px-3 py-1 text-xs text-main transition-colors hover:bg-[linear-gradient(var(--color-state-hover),var(--color-state-hover))] disabled:opacity-50"
              onClick={() => (connected.includes(name) ? tryConnector(name) : void connect(name))}
            >
              {buttonLabel(
                name,
                active === name || signingIn.includes(name),
                connected.includes(name),
              )}
            </button>
          ))}
      {Dialog && binding && (
        <Dialog
          open
          teamId={teamId}
          onClose={() => setBinding(undefined)}
          onBound={() => void bound(binding)}
        />
      )}
    </div>
  )
}
