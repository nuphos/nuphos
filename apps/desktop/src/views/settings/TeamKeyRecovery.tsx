import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'

import { Field } from './shared'
import { inputClasses } from './styles'
import { vaultCard } from './VaultDevices'

import type { TeamKeyStatus } from '../../types/vault'

/** The groups typed back, counted from 1: enough to show that the code was written down. */
const CHECKED = [3, 6]

/** Reads typed characters as the main process does: any case, no dashes, look-alikes as digits. */
const typed = (text: string) =>
  text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')

/** A new recovery code, shown this once. Only its own buttons close it: a stray click would lose it. */
export function RecoveryCodeDialog({
  teamId,
  teamName,
  code,
  onClose,
}: {
  teamId: string
  teamName: string
  code: string
  onClose: () => void
}) {
  const groups = code.split('-')
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const matches = CHECKED.every((n) => typed(answers[n] ?? '') === groups[n - 1])
  const verify = useMutation({
    mutationFn: () => api.vaultTeamVerifyRecovery(teamId, code),
    onSuccess: onClose,
    onError: (err) => toast.apiError(t('Could not confirm the recovery code'), err),
  })

  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      toast.success(t('Recovery code copied'))
    } catch {
      toast.error(t('Could not copy the recovery code'), t('Clipboard was blocked.'))
    }
  }

  async function save() {
    try {
      const { saved, path } = await api.saveTextFile(
        'nuphos-recovery-code.txt',
        `${t('Nuphos recovery code for {team}', { team: teamName })}\n\n${code}\n`,
      )

      if (saved) toast.success(t('Recovery code saved'), path)
    } catch (err) {
      toast.apiError(t('Could not save the recovery code'), err)
    }
  }

  return (
    <Modal
      open
      width={520}
      title={t('Save your recovery code')}
      description={t(
        'If every device that holds the team key is lost, this code is the only way back in. Nuphos cannot show it again. Anyone who has it can read the team’s encrypted content.',
      )}
      focusFirstControl={false}
      footer={
        <div className="flex justify-end gap-2 px-5 py-4">
          <Button type="button" variant="secondary" disabled={verify.isPending} onClick={onClose}>
            {t('Close without confirming')}
          </Button>
          <Button
            type="button"
            disabled={!matches || verify.isPending}
            onClick={() => verify.mutate()}
          >
            {t('Finish')}
          </Button>
        </div>
      }
    >
      <div className="px-5 pb-1">
        <div className="grid grid-cols-4 gap-2">
          {groups.map((group, i) => (
            <div
              key={i}
              className="rounded-md border border-line-control bg-surface py-2 text-center"
            >
              <span className="block text-[11px] text-tertiary">{i + 1}</span>
              <span className="select-text font-mono text-[15px] text-main">{group}</span>
            </div>
          ))}
        </div>
        <div className="mt-3 flex gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => void copy()}>
            {t('Copy')}
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => void save()}>
            {t('Save as file…')}
          </Button>
        </div>
        <p className="mt-6 text-[13px] font-medium text-main">{t('Check that you saved it')}</p>
        <p className="mb-3 mt-1 text-[12.5px] text-tertiary">
          {t(
            'Type groups 3 and 6 from where you saved the code. Without this check the code does not count as a backup, and you would create a new one.',
          )}
        </p>
        <div className="grid grid-cols-2 gap-3">
          {CHECKED.map((n) => (
            <Field key={n} label={t('Group {number}', { number: n })}>
              <input
                value={answers[n] ?? ''}
                onChange={(e) => setAnswers({ ...answers, [n]: e.target.value })}
                autoComplete="off"
                spellCheck={false}
                className={`${inputClasses} font-mono`}
              />
            </Field>
          ))}
        </div>
      </div>
    </Modal>
  )
}

/** An administrator's way back when no device that holds the key is at hand. */
export function UseRecoveryCodeDialog({
  onSubmit,
  onClose,
}: {
  onSubmit: (code: string) => Promise<void>
  onClose: () => void
}) {
  const [code, setCode] = useState('')
  const submit = useMutation({ mutationFn: () => onSubmit(code), onSuccess: onClose })

  return (
    <Modal
      open
      onClose={onClose}
      closeOnBackdrop={false}
      title={t('Use the recovery code')}
      description={t('It gives this computer the team key without another device.')}
      footer={
        <div className="flex justify-end gap-2 px-5 py-4">
          <Button type="button" variant="secondary" disabled={submit.isPending} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            type="submit"
            form="use-recovery-code"
            disabled={!code.trim() || submit.isPending}
          >
            {t('Continue')}
          </Button>
        </div>
      }
    >
      <form
        id="use-recovery-code"
        className="px-5 pb-1"
        onSubmit={(e) => {
          e.preventDefault()
          submit.mutate()
        }}
      >
        <Field label={t('Recovery code')}>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={`${inputClasses} font-mono`}
          />
        </Field>
        {submit.isError && (
          <p role="alert" className="mt-2 text-[12.5px] text-error">
            {parseAtlasError(submit.error).message}
          </p>
        )}
      </form>
    </Modal>
  )
}

/** Whether losing every device still leaves a way back, and the button that makes one. */
export function Backup({
  status,
  busy,
  onNewCode,
}: {
  status: TeamKeyStatus
  busy: boolean
  onNewCode: () => void
}) {
  const [replacing, setReplacing] = useState(false)
  const { recoveryVerifiedAt, personalDevices, satisfied } = status.backup

  return (
    <>
      <h2 className="mb-2 text-[13.5px] font-medium text-main">{t('Recovery code')}</h2>
      <div className={`${vaultCard} mb-8`}>
        <p className={`text-[13px] ${satisfied ? 'text-main' : 'text-warning'}`}>
          {recoveryVerifiedAt
            ? t('Saved and checked on {date}.', {
                date: new Date(recoveryVerifiedAt).toLocaleDateString(),
              })
            : satisfied
              ? t('No confirmed recovery code. {count} devices hold the team key.', {
                  count: personalDevices,
                })
              : t('The team key is not backed up.')}
        </p>
        <p className="mt-1 text-[12.5px] text-tertiary">
          {t(
            'If every device that holds the team key is lost, the recovery code is the only way back in. Nuphos cannot recover the key for you.',
          )}{' '}
          {!status.holds && t('Do this on a device that holds the team key.')}
        </p>
        {status.holds && (
          <Button
            type="button"
            size="sm"
            variant={satisfied ? 'secondary' : 'primary'}
            className="mt-3"
            disabled={busy}
            onClick={() => (recoveryVerifiedAt ? setReplacing(true) : onNewCode())}
          >
            {recoveryVerifiedAt ? t('Replace recovery code') : t('Create recovery code')}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={replacing}
        title={t('Replace the recovery code?')}
        description={t(
          'The code you saved stops working right away, and the team key then needs a new version.',
        )}
        confirmLabel={t('Replace')}
        destructive
        onConfirm={onNewCode}
        onClose={() => setReplacing(false)}
      />
    </>
  )
}
