import { t } from '../../i18n'
import { Field } from '../settings/shared'
import { inputClasses } from '../settings/styles'

import { McpRedirectUrl } from './McpRedirectUrl'
import { signsEveryoneOut, updateDraftUrl } from './mcpServerEditorDraft'
import { HeaderFields, OAuthAdvancedFields, ServerNameField } from './McpServerEditorFields'
import { mcpServerAuthType } from './mcpServerStatus'

import type { Draft, McpServerEditorTarget } from './mcpServerEditorDraft'

export function McpServerForm({
  teamId,
  target,
  addedHere,
  draft,
  setDraft,
  advancedOpen,
  setAdvancedOpen,
}: {
  teamId: string
  target: McpServerEditorTarget
  /** Added from this dialog, so there is nobody to sign out yet. */
  addedHere: boolean
  draft: Draft
  setDraft: (draft: Draft) => void
  advancedOpen: boolean
  setAdvancedOpen: (open: boolean) => void
}) {
  const original = target && target !== 'new' ? target : undefined
  const switchingAuthType = original !== undefined && draft.authType !== mcpServerAuthType(original)

  return (
    <div className="space-y-4 px-5 py-4">
      <ServerNameField
        name={draft.name}
        saved={original?.name}
        onChange={(name) => setDraft({ ...draft, name })}
      />
      <Field label={t('URL')}>
        <input
          value={draft.url}
          onChange={(e) => setDraft(updateDraftUrl(draft, e.target.value, original?.url))}
          maxLength={2048}
          placeholder="https://example.com/mcp"
          className={inputClasses}
        />
      </Field>
      <div>
        <div className="mb-1.5 text-[12.5px] font-medium text-secondary">{t('Authentication')}</div>
        <div
          role="radiogroup"
          aria-label={t('Authentication')}
          className="grid grid-cols-2 gap-1 rounded-lg border border-line-control/70 bg-surface-sunken p-1"
        >
          {(
            [
              ['headers', t('Static headers')],
              ['oauth', t('Browser sign-in')],
            ] as const
          ).map(([value, label]) => {
            const selected = draft.authType === value

            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  setDraft({ ...draft, authType: value })
                  if (value !== 'oauth') setAdvancedOpen(false)
                }}
                className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                  selected ? 'bg-surface text-main shadow-sm' : 'text-secondary hover:text-main'
                }`}
              >
                {label}
              </button>
            )
          })}
        </div>
        <p className="mt-1.5 text-[12px] text-tertiary">
          {draft.authType === 'oauth'
            ? t('Each person signs in with their own account.')
            : t('Managed by team admins; shared across team conversations.')}
        </p>
        {switchingAuthType && (
          <p className="mt-1.5 text-[12px] text-warning">
            {draft.authType === 'oauth'
              ? t('Switching removes the saved headers.')
              : t("Switching removes everyone's sign-ins.")}
          </p>
        )}
        {!addedHere && signsEveryoneOut(draft, target) && (
          <p className="mt-1.5 text-[12px] text-warning">
            {t('Saving signs everyone out of this server.')}
          </p>
        )}
      </div>
      {draft.authType === 'oauth' && <McpRedirectUrl teamId={teamId} />}
      {draft.authType === 'headers' ? (
        <HeaderFields
          headers={draft.headers}
          onChange={(headers) => setDraft({ ...draft, headers })}
        />
      ) : (
        <OAuthAdvancedFields
          draft={draft}
          expanded={advancedOpen}
          onToggle={() => setAdvancedOpen(!advancedOpen)}
          onChange={(patch) => setDraft({ ...draft, ...patch })}
        />
      )}
    </div>
  )
}
