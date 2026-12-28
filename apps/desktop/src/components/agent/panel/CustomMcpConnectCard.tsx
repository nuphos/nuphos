import { Check, Loader2 } from 'lucide-react'
import { useContext, useEffect, useState } from 'react'

import { t } from '../../../i18n'
import { customMcpCallbackFailureReason } from '../../../views/settings/customMcpSignInError'
import {
  connectCustomMcpServer,
  CUSTOM_MCP_OAUTH_CHANGED,
} from '../../../views/settings/personalCredentials'
import { CloudLogo } from '../../CloudLogo'
import { Button } from '../../ui/button'

import { WhyNotOpen } from './ChoiceCard'
import { ConnectCardContext } from './connectCardContext'
import { customMcpConnectStatus } from './customMcpCardModel'

import type { PersonalCredentialDeepLinkPayload } from '../../../types'
import type { CustomMcpRowStatus } from './customMcpCardModel'
import type { CardAnswerState } from './replyTarget'

type Phase = 'idle' | 'connecting' | 'error'

function selectMcpServerId(ids: readonly string[], serverId: string): string[] {
  const normalized = serverId.toLowerCase()

  return ids.some((id) => id.toLowerCase() === normalized) ? [...ids] : [...ids, serverId]
}

function actionLabelFor(status: CustomMcpRowStatus): string {
  if (status === 'available') return t('Use in task')
  if (status === 'expired') return t('Sign in again')

  return t('Sign in')
}

function CustomMcpRow({
  name,
  url,
  status,
  errorReason,
  interactive,
  onSignIn,
  onSelect,
}: {
  name: string
  url?: string
  status: CustomMcpRowStatus
  errorReason?: string
  interactive: boolean
  onSignIn: () => void
  onSelect: () => void
}) {
  const busy = status === 'connecting'

  let trailing: React.ReactNode

  if (status === 'connected') {
    trailing = (
      <span className="t-share-in inline-flex items-center gap-1 text-[12.5px] font-medium text-success">
        <Check className="t-share-pop h-3.5 w-3.5" strokeWidth={2.4} aria-hidden="true" />
        {t('Connected')}
      </span>
    )
  } else if (!interactive) {
    trailing = <span className="text-[12px] text-tertiary">{t('Not signed in')}</span>
  } else {
    trailing = (
      <Button
        variant="secondary"
        size="sm"
        className="h-7 min-w-[84px] px-2.5 text-[12.5px]"
        disabled={busy}
        onClick={status === 'available' ? onSelect : onSignIn}
      >
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label={t('Signing in')} />
        ) : (
          actionLabelFor(status)
        )}
      </Button>
    )
  }

  return (
    <li className="border-t border-line-control/60 px-4 py-2.5">
      <div className="flex items-center gap-3">
        <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-surface-sheet">
          <CloudLogo provider="mcp" size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-main">{name}</div>
          {url && <div className="truncate text-[12px] text-tertiary">{url}</div>}
        </div>
        {trailing}
      </div>
      {status === 'error' && (
        <p className="mt-1.5 break-words text-[12px] text-status-danger">
          {errorReason
            ? t("Sign-in didn't finish: {reason}", { reason: errorReason })
            : t("Sign-in didn't finish. Try again.")}
        </p>
      )}
    </li>
  )
}

export function CustomMcpConnectCard({
  toolCallId,
  teamId,
  serverIds,
  reason,
  state,
}: {
  toolCallId: string
  teamId?: string
  serverIds: string[]
  reason: string
  state: CardAnswerState
}) {
  const credentials = useContext(ConnectCardContext)?.credentials
  const interactive = Boolean(credentials && teamId) && state === 'open'
  const [phases, setPhases] = useState<Record<string, Phase>>({})
  const [errorReasons, setErrorReasons] = useState<Record<string, string | undefined>>({})
  const servers = credentials?.options.mcpServers ?? []

  const serverOf = (id: string) =>
    servers.find((item) => item.id.toLowerCase() === id.toLowerCase())
  const nameOfServer = (id: string) => serverOf(id)?.name ?? t('MCP server')
  const setPhase = (id: string, phase: Phase) =>
    setPhases((prev) => ({ ...prev, [id.toLowerCase()]: phase }))

  useEffect(() => {
    if (!interactive || !credentials) return
    const onOAuthEvent = (raw: Event) => {
      const event = raw as CustomEvent<PersonalCredentialDeepLinkPayload | undefined>
      const detail = event.detail

      if (detail?.provider !== 'custom-mcp') return
      const targetId = detail.serverId?.toLowerCase()
      const matched = targetId
        ? serverIds.find((id) => id.toLowerCase() === targetId)
        : serverIds.find((id) => phases[id.toLowerCase()] === 'connecting')

      if (!matched) return
      const normalized = matched.toLowerCase()
      const wasConnecting = phases[normalized] === 'connecting'

      if (!wasConnecting) {
        // Another surface completed sign-in: refresh options so this open card
        // updates to "Use in task", without silently mutating its selection.
        if (!detail.error) credentials.onOpen()

        return
      }
      event.preventDefault()
      if (detail.error) {
        const why = customMcpCallbackFailureReason(detail.error, detail.reason)

        setErrorReasons((prev) => ({ ...prev, [normalized]: why }))
        setPhase(normalized, 'error')

        return
      }
      setPhase(normalized, 'idle')
      credentials.onOpen()
      if (!credentials.value.allCredentials) {
        const nextIds = selectMcpServerId(credentials.value.mcpServerIds, matched)

        if (nextIds.length !== credentials.value.mcpServerIds.length) {
          credentials.onChange({ ...credentials.value, mcpServerIds: nextIds })
        }
      }
    }

    window.addEventListener(CUSTOM_MCP_OAUTH_CHANGED, onOAuthEvent)

    return () => window.removeEventListener(CUSTOM_MCP_OAUTH_CHANGED, onOAuthEvent)
  }, [credentials, interactive, phases, serverIds])

  const statusOf = (serverId: string): CustomMcpRowStatus =>
    credentials
      ? customMcpConnectStatus(
          serverId,
          credentials.value,
          servers,
          phases[serverId.toLowerCase()] ?? 'idle',
        )
      : 'idle'

  async function signIn(serverId: string) {
    if (!teamId) return
    const normalized = serverId.toLowerCase()

    setPhase(normalized, 'connecting')
    setErrorReasons((prev) => ({ ...prev, [normalized]: undefined }))
    const result = await connectCustomMcpServer(teamId, serverId, { silent: true })

    if (!result.ok) {
      setErrorReasons((prev) => ({ ...prev, [normalized]: result.reason }))
      setPhase(normalized, 'error')
    }
  }

  function selectServer(serverId: string) {
    if (!credentials) return
    credentials.onChange({
      ...credentials.value,
      mcpServerIds: selectMcpServerId(credentials.value.mcpServerIds, serverId),
    })
  }

  const singleName = serverIds.length === 1 ? nameOfServer(serverIds[0]) : undefined

  return (
    <div
      data-tool-call-id={toolCallId}
      data-decision-question={reason || undefined}
      className="overflow-hidden rounded-xl surface-raised bg-surface-raised"
    >
      <div className="px-4 pb-2.5 pt-3.5">
        <div className="text-[13.5px] font-medium text-main">
          {singleName ? t('Sign in to {name}', { name: singleName }) : t('Sign in to continue')}
        </div>
        <p className="mt-1 text-[12.5px] leading-snug text-secondary">
          {singleName
            ? t(
                "This task needs your own account on {name}. You'll sign in in your browser, then it continues automatically.",
                { name: singleName },
              )
            : t(
                "This task needs your own account. You'll sign in in your browser, then it continues automatically.",
              )}
        </p>
      </div>
      <ul>
        {serverIds.map((serverId) => (
          <CustomMcpRow
            key={serverId}
            name={nameOfServer(serverId)}
            url={serverOf(serverId)?.url}
            status={statusOf(serverId)}
            errorReason={errorReasons[serverId.toLowerCase()]}
            interactive={interactive}
            onSignIn={() => void signIn(serverId)}
            onSelect={() => selectServer(serverId)}
          />
        ))}
      </ul>
      {!serverIds.some((id) => statusOf(id) === 'connected') && (
        <WhyNotOpen state={state} className="px-4 pb-3" />
      )}
    </div>
  )
}
