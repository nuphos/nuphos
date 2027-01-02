import { X } from 'lucide-react'
import { useContext, useState } from 'react'

import { t } from '../../../i18n'
import { Button } from '../../ui/button'

import { ConnectCardContext } from './connectCardContext'
import { secretFieldsSavedReply, secretSavedReply } from './connectCardModel'
import { AgentQuote } from './ConnectCardRows'
import { DecisionAnswersContext } from './decisionAnswers'
import { DismissReason } from './DismissReason'
import { secretSaveFailure } from './secretCardModel'
import { SecretBlocked, SecretDone } from './SecretCardStates'
import { SecretVaultSave } from './SecretVaultSave'
import { useSecretVault } from './useSecretVault'

import type { CardAnswerState } from './replyTarget'
import type { SecretField } from './secretCardModel'

/**
 * A secret the agent asked for: the value goes straight to a file on its
 * runtime, and only the file's path is sent as the reply. With `fields` it
 * asks for a website form's details together, one file each, and names the
 * site they are entered on. A connector's value is sealed, and only its handle
 * is sent. A single secret can be kept in the person's Vault too. Dismiss declines
 * it instead: the agent is told no value is coming, and nothing is sent. Once
 * saved, dismissed or closed, the card is one line.
 */
export function SecretCard({
  toolCallId,
  requestId,
  name,
  reason,
  fields,
  site,
  forConnector,
  state,
}: {
  toolCallId: string
  requestId?: string
  name: string
  reason: string
  /** The details asked for together, and the site they are entered on. */
  fields?: SecretField[]
  site?: string
  /** The value is sealed for manage_connector, not written to a file. */
  forConnector?: true
  /** Whether the value can be sent now, and if not, why. */
  state: CardAnswerState
}) {
  const ctx = useContext(ConnectCardContext)
  const answered = useContext(DecisionAnswersContext).has(toolCallId)
  // One value per field; a single secret is the only one.
  const [values, setValues] = useState<string[]>(() => (fields ?? [name]).map(() => ''))
  const [revealed, setRevealed] = useState(false)
  const value = values[0] ?? ''
  const setValue = (next: string, index = 0) =>
    setValues((current) => current.map((old, at) => (at === index ? next : old)))
  const complete = values.every(Boolean)
  const [phase, setPhase] = useState<'idle' | 'saving' | 'sent' | 'outdated' | 'error' | 'vault'>(
    'idle',
  )
  const interactive = Boolean(ctx?.saveSecret) && state === 'open'
  const [dismissed, setDismissed] = useState<'no' | 'sending' | 'yes'>('no')
  const [asking, setAsking] = useState(false)
  const vault = useSecretVault(name)
  const submit = async () => {
    if (!ctx?.saveSecret || !complete || !vault.ready || dismissed !== 'no') return
    setPhase('saving')
    try {
      // One after another: a failure leaves nothing sent, and a retry writes every field again.
      const saved: { name: string; path: string }[] = []

      for (const [index, field] of (fields ?? [{ name }]).entries())
        saved.push({
          name: field.name,
          path: await ctx.saveSecret(field.name, values[index] ?? ''),
        })
      if (vault.on) {
        const kept = await vault.save(value).then(
          () => true,
          () => false,
        )

        // The runtime has the file, but the agent is not told yet: the value stays to try
        // again or to go on without the Vault.
        if (!kept) return setPhase('vault')
      }
      setValues((current) => current.map(() => ''))
      setPhase('sent')
      ctx.send(
        fields
          ? secretFieldsSavedReply(name, saved)
          : `${secretSavedReply(name)}${saved[0]?.path ?? ''}`,
        {
          toolCallId,
          requestId,
          question: reason,
          secretName: name,
        },
      )
    } catch (error) {
      setPhase(secretSaveFailure(error))
    }
  }
  const saved = phase === 'sent' || answered

  if (dismissed === 'yes')
    return (
      <div data-tool-call-id={toolCallId} className="text-[12px] text-tertiary">
        {t('Dismissed. It carries on without an answer.')}
      </div>
    )
  if (saved || state === 'closed')
    return (
      <SecretDone
        toolCallId={toolCallId}
        name={fields && site ? site : name}
        saved={saved}
        forConnector={forConnector}
        inVault={phase === 'sent' && vault.on}
      />
    )
  // A runtime too old for an inline value refuses it by design: the card names
  // the update instead of a retry that would fail the same way.
  const outdated = phase === 'outdated'
  // Where the value goes: one file, a seal for the connector, or files entered on a site.
  let destination = t(
    'The value is written to a file on the runtime and never appears in this conversation.',
  )

  if (forConnector)
    destination = t(
      'The value is sealed for the connector and never reaches the runtime or this conversation.',
    )
  if (fields && site)
    destination = t(
      'The values are written to files on the runtime and entered on {site} without passing through this conversation.',
      { site },
    )

  return (
    <div
      data-tool-call-id={toolCallId}
      data-decision-question={reason || undefined}
      className="overflow-hidden rounded-xl surface-raised bg-surface-raised"
    >
      <div className="px-4 pb-2.5 pt-3.5">
        <div className="text-[13.5px] font-medium text-main">
          {fields && site ? (
            t('Details needed for {site}', { site })
          ) : (
            <>
              {t('Secret needed:')} <span className="font-mono">{name}</span>
            </>
          )}
        </div>
        {reason && <AgentQuote text={reason} />}
      </div>
      <div className="border-t border-line-control/60 px-4 py-2.5">
        {phase === 'outdated' && (
          <div className="mt-1.5 text-[12px] text-status-warning">
            {t(
              'The computer running this task needs a newer Nuphos Desktop to save a secret. Update Nuphos Desktop there, then ask again.',
            )}
          </div>
        )}
        {!outdated && fields && (
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            {fields.map((field, index) => (
              <label key={field.name} className="flex flex-col gap-1">
                <span className="text-[12.5px] text-secondary">{field.label}</span>
                <input
                  type={revealed ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={values[index] ?? ''}
                  disabled={!interactive || phase === 'saving'}
                  onChange={(event) => setValue(event.target.value, index)}
                  className="min-w-0 rounded-md border border-line-control bg-surface px-2.5 py-1.5 font-mono text-[12.5px] text-main outline-none focus:border-line-focus"
                />
              </label>
            ))}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                aria-pressed={revealed}
                onClick={() => setRevealed((shown) => !shown)}
                className="text-[12px] text-tertiary hover:text-secondary"
              >
                {revealed ? t('Hide values') : t('Reveal values')}
              </button>
              <Button
                type="submit"
                size="sm"
                disabled={
                  !interactive || !complete || phase === 'saving' || dismissed === 'sending'
                }
              >
                {phase === 'saving' ? t('Saving…') : t('Send securely')}
              </Button>
            </div>
          </form>
        )}
        {!outdated && !fields && (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label={name}
              placeholder={t('Paste the value')}
              value={value}
              disabled={!interactive || phase === 'saving'}
              onChange={(event) => setValue(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-line-control bg-surface px-2.5 py-1.5 font-mono text-[12.5px] text-main outline-none focus:border-line-focus"
            />
            <Button
              type="submit"
              size="sm"
              disabled={
                !interactive ||
                !value ||
                !vault.ready ||
                phase === 'saving' ||
                dismissed === 'sending'
              }
            >
              {phase === 'saving' ? t('Saving…') : t('Send securely')}
            </Button>
          </form>
        )}
        {/* A connector keeps its own sealed copy, and a website's form details are not one secret. */}
        {!outdated && !fields && !forConnector && interactive && vault.offered && (
          <SecretVaultSave vault={vault} disabled={phase === 'saving'} />
        )}
        {phase === 'vault' && vault.on && (
          <div className="mt-1.5 text-[12px] text-status-danger">
            {t(
              'The value is on the computer that asked for it, but it could not be saved to your Vault. Try again, or untick the box to continue without saving.',
            )}
          </div>
        )}
        {phase === 'error' && (
          <div className="mt-1.5 text-[12px] text-status-danger">
            {forConnector
              ? t('Could not seal it for the connector. Try again.')
              : t('Could not save it on the runtime. Try again.')}
          </div>
        )}
        {!outdated && <SecretBlocked state={ctx?.saveSecret ? state : 'notOwner'} />}
        {/* Declining is an answer anyone who may answer here can give, as on a question card. */}
        {ctx?.answer && ctx.dismiss && (
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            disabled={dismissed === 'sending' || phase === 'saving'}
            onClick={() => setAsking((open) => !open)}
          >
            <X aria-hidden className="size-3.5" />
            {t('Dismiss')}
          </Button>
        )}
        {asking && ctx?.answer && ctx.dismiss && (
          <div className="mt-2">
            <DismissReason
              onDismiss={(why) => {
                setDismissed('sending')
                void ctx
                  .dismiss?.({ toolCallId, requestId, question: reason, secretName: name }, why)
                  .then((ok) => setDismissed(ok ? 'yes' : 'no'))
              }}
              onClose={() => setAsking(false)}
            />
          </div>
        )}
        {!outdated && <div className="mt-1.5 text-[11.5px] text-tertiary">{destination}</div>}
      </div>
    </div>
  )
}
