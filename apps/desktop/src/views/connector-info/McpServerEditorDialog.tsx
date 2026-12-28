import { useState } from 'react'

import { api } from '../../api'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { refreshMcpServers } from '../../lib/query/mcp-servers'
import { Field } from '../settings/shared'
import { inputClasses } from '../settings/styles'

import { McpRedirectUrl } from './McpRedirectUrl'
import { draftOf, inputOf, serverNameProblem, updateDraftUrl } from './mcpServerEditorDraft'
import { HeaderFields, OAuthAdvancedFields, ServerNameField } from './McpServerEditorFields'
import { mcpServerAuthType } from './mcpServerStatus'

import type { McpServerAuthType } from '../../types/mcp-servers'
import type { Draft, McpServerEditorTarget } from './mcpServerEditorDraft'

export type { McpServerEditorTarget }

export function McpServerEditorDialog({
  teamId,
  target,
  onClose,
  onSaved,
}: {
  teamId: string
  target: McpServerEditorTarget
  onClose: () => void
  onSaved?: () => void
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(target))
  const [saving, setSaving] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [openedFor, setOpenedFor] = useState<McpServerEditorTarget>(target)

  if (target !== openedFor) {
    setOpenedFor(target)
    setDraft(draftOf(target))
    setSaving(false)
    setAdvancedOpen(false)
  }

  const originalUrl = target && target !== 'new' ? target.url : undefined
  const savedName = target && target !== 'new' ? target.name : undefined
  const originalAuthType: McpServerAuthType | undefined =
    target && target !== 'new' ? mcpServerAuthType(target) : undefined
  const switchingAuthType = originalAuthType !== undefined && draft.authType !== originalAuthType

  async function save() {
    const input = inputOf(draft, originalUrl)

    if (!input.name || !/^https?:\/\//i.test(input.url)) {
      toast.error(t('Missing details'), t('Give the MCP server a name and a valid URL.'))

      return
    }
    setSaving(true)
    try {
      if (target === 'new') await api.atlasCreateMcpServer(teamId, input)
      else if (target) await api.atlasUpdateMcpServer(teamId, target.id, input)
      toast.success(t('MCP server saved'))
      refreshMcpServers(teamId)
      onSaved?.()
      onClose()
    } catch (err) {
      toast.apiError(t('Couldn’t save the MCP server'), err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={target === 'new' ? t('New MCP server') : t('Edit MCP server')}
      description={t(
        'Remote MCP servers registered here can be selected in a conversation’s connector menu.',
      )}
      width={600}
      footer={
        <div className="flex items-center justify-end gap-2 px-5 py-3">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={saving || serverNameProblem(draft.name, savedName) !== null}
            onClick={() => void save()}
          >
            {saving ? t('Saving…') : t('Save')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 px-5 py-4">
        <ServerNameField
          name={draft.name}
          saved={savedName}
          onChange={(name) => setDraft({ ...draft, name })}
        />
        <Field label={t('URL')}>
          <input
            value={draft.url}
            onChange={(e) => setDraft(updateDraftUrl(draft, e.target.value, originalUrl))}
            maxLength={2048}
            placeholder="https://example.com/mcp"
            className={inputClasses}
          />
        </Field>
        <div>
          <div className="mb-1.5 text-[12.5px] font-medium text-secondary">
            {t('Authentication')}
          </div>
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
            onToggle={() => setAdvancedOpen((open) => !open)}
            onChange={(patch) => setDraft({ ...draft, ...patch })}
          />
        )}
      </div>
    </Modal>
  )
}
