import { useState } from 'react'

import { api } from '../../api'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { queryClient } from '../../lib/query/client'
import { mcpOAuthCallbackQuery, refreshMcpServers } from '../../lib/query/mcp-servers'

import { draftOf, inputOf, serverNameProblem } from './mcpServerEditorDraft'
import { McpServerForm } from './McpServerForm'
import { stepAfterSave, useMcpAfterSave } from './useMcpAfterSave'

import type { TeamMcpServer } from '../../types/mcp-servers'
import type { Draft, McpServerEditorTarget } from './mcpServerEditorDraft'
import type { McpEditorStep } from './useMcpAfterSave'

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
  const [saved, setSaved] = useState<TeamMcpServer | null>(null)
  const [step, setStep] = useState<McpEditorStep>('form')

  if (target !== openedFor) {
    setOpenedFor(target)
    setDraft(draftOf(target))
    setSaving(false)
    setAdvancedOpen(false)
    // Kept while closing, so the dialog does not flash the form on its way out.
    if (target !== null) {
      setSaved(null)
      setStep('form')
    }
  }

  // Once saved, a further save from this dialog edits that server.
  const current = saved ?? target
  const originalUrl = current && current !== 'new' ? current.url : undefined
  const savedName = current && current !== 'new' ? current.name : undefined
  const afterSave = useMcpAfterSave({
    teamId,
    saved,
    step,
    open: target !== null,
    onClose,
    onEdit: () => setStep('form'),
    onEditAdvanced: () => {
      setStep('form')
      setAdvancedOpen(true)
    },
  })

  async function save() {
    const input = inputOf(draft, originalUrl)

    if (!input.name || !/^https?:\/\//i.test(input.url)) {
      toast.error(t('Missing details'), t('Give the MCP server a name and a valid URL.'))

      return
    }
    setSaving(true)
    try {
      const server =
        current === 'new' || !current
          ? await api.atlasCreateMcpServer(teamId, input)
          : await api.atlasUpdateMcpServer(teamId, current.id, input)

      refreshMcpServers(teamId)
      onSaved?.()
      const redirectUri = queryClient.getQueryData(mcpOAuthCallbackQuery(teamId).queryKey)
      const next = stepAfterSave(input.authType, server, redirectUri)

      if (next) {
        setSaved(server)
        setDraft(draftOf(server))
        setStep(next)

        return
      }
      toast.success(t('MCP server saved'))
      onClose()
    } catch (err) {
      toast.apiError(t('Couldn’t save the MCP server'), err)
    } finally {
      setSaving(false)
    }
  }

  const view = afterSave ?? {
    title: current === 'new' ? t('New MCP server') : t('Edit MCP server'),
    description: t(
      'Remote MCP servers registered here can be selected in a conversation’s connector menu.',
    ),
    footer: (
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
    ),
    body: (
      <McpServerForm
        teamId={teamId}
        target={current}
        addedHere={target === 'new'}
        draft={draft}
        setDraft={setDraft}
        advancedOpen={advancedOpen}
        setAdvancedOpen={setAdvancedOpen}
      />
    ),
  }

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={view.title}
      description={view.description}
      width={600}
      footer={view.footer}
    >
      {view.body}
    </Modal>
  )
}
