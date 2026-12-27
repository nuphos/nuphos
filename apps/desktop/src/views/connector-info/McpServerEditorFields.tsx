import clsx from 'clsx'
import { ChevronRight, X as XIcon } from 'lucide-react'

import { Button } from '../../components/ui/button'
import { IconButton } from '../../components/ui/icon-button'
import { t } from '../../i18n'
import { Field } from '../settings/shared'
import { inputClasses } from '../settings/styles'

import { serverNameProblem } from './mcpServerEditorDraft'

import type { Draft, HeaderRow } from './mcpServerEditorDraft'

export function HeaderFields({
  headers,
  onChange,
}: {
  headers: HeaderRow[]
  onChange: (headers: HeaderRow[]) => void
}) {
  const setHeader = (index: number, patch: Partial<HeaderRow>) =>
    onChange(headers.map((h, i) => (i === index ? { ...h, ...patch } : h)))

  return (
    <fieldset>
      <legend className="mb-1.5 text-[12.5px] font-medium text-secondary">{t('Headers')}</legend>
      <p className="mb-2 text-[12px] text-tertiary">
        {t(
          'Sent with every request, e.g. Authorization: Bearer <key>. Values are stored encrypted and never shown again.',
        )}
      </p>
      <div className="space-y-2">
        {headers.map((header, index) => (
          <div key={index} className="flex items-center gap-2">
            <div className="w-2/5 shrink-0">
              <input
                value={header.name}
                onChange={(e) => setHeader(index, { name: e.target.value, saved: false })}
                placeholder="Authorization"
                aria-label={t('Header name')}
                className={inputClasses}
              />
            </div>
            <div className="min-w-0 flex-1">
              <input
                type="password"
                value={header.value}
                onChange={(e) => setHeader(index, { value: e.target.value })}
                placeholder={header.saved ? t('Saved. Leave blank to keep it.') : 'Bearer …'}
                aria-label={t('Header value')}
                className={inputClasses}
              />
            </div>
            <IconButton
              label={t('Remove header')}
              icon={<XIcon />}
              onClick={() => onChange(headers.filter((_, i) => i !== index))}
            />
          </div>
        ))}
      </div>
      {headers.length < 10 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-2"
          onClick={() => onChange([...headers, { name: '', value: '', saved: false }])}
        >
          + {t('Add header')}
        </Button>
      )}
    </fieldset>
  )
}

export function OAuthAdvancedFields({
  draft,
  expanded,
  onToggle,
  onChange,
}: {
  draft: Draft
  expanded: boolean
  onToggle: () => void
  onChange: (patch: Partial<Draft>) => void
}) {
  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="inline-flex items-center gap-1 text-[12.5px] font-medium text-secondary transition-colors hover:text-main"
      >
        <ChevronRight
          className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`}
          strokeWidth={2}
        />
        {t('Advanced')}
      </button>
      {expanded && (
        <div className="mt-3 space-y-3 rounded-lg border border-line-control/60 bg-surface-sunken/40 p-3.5">
          <Field label={t('Client ID')}>
            <input
              value={draft.clientId}
              onChange={(e) => onChange({ clientId: e.target.value })}
              maxLength={512}
              placeholder={t('Optional')}
              className={inputClasses}
            />
          </Field>
          <Field label={t('Client secret')}>
            <input
              type="password"
              value={draft.clientSecret}
              onChange={(e) => onChange({ clientSecret: e.target.value })}
              maxLength={4096}
              placeholder={
                draft.hasClientSecret ? t('Saved. Leave blank to keep it.') : t('Optional')
              }
              className={inputClasses}
            />
          </Field>
          <Field label={t('Scopes')}>
            <input
              value={draft.scopes}
              onChange={(e) => onChange({ scopes: e.target.value })}
              maxLength={1024}
              placeholder="read write"
              className={inputClasses}
            />
          </Field>
        </div>
      )}
    </div>
  )
}

/** The name, with why the backend would refuse it said at the field. */
export function ServerNameField({
  name,
  saved,
  onChange,
}: {
  name: string
  saved?: string
  onChange: (name: string) => void
}) {
  const problem = serverNameProblem(name, saved)

  return (
    <Field label={t('Name')}>
      <input
        value={name}
        onChange={(e) => onChange(e.target.value)}
        maxLength={64}
        placeholder={t('e.g. homelab-mcp')}
        aria-invalid={problem !== null}
        className={clsx(inputClasses, problem && '!border-error')}
        autoFocus
      />
      <span className={clsx('block mt-1.5 text-[12px]', problem ? 'text-error' : 'text-tertiary')}>
        {problem === 'reserved'
          ? t('This name is reserved by Nuphos.')
          : t(
              'Start with a letter or digit, then use letters, digits, hyphens or underscores. No spaces.',
            )}
      </span>
    </Field>
  )
}
