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
import { McpSignInBody, McpSignInFooter } from './McpSignInStep'
import { useMcpSignIn } from './useMcpSignIn'

import type { TeamMcpServer } from '../../types/mcp-servers'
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
  const [saved, setSaved] = useState<TeamMcpServer | null>(null)
  const [signingIn, setSigningIn] = useState(false)

  if (target !== openedFor) {
    setOpenedFor(target)
    setDraft(draftOf(target))
    setSaving(false)
    setAdvancedOpen(false)
    // Kept while closing, so the dialog does not flash the form on its way out.
    if (target !== null) {
      setSaved(null)
      setSigningIn(false)
    }
  }

  // Once saved, a further save from this dialog edits that server.
  const current = saved ?? target
  const originalUrl = current && current !== 'new' ? current.url : undefined
  const savedName = current && current !== 'new' ? current.name : undefined
  const signInServer = signingIn ? saved : null
  const signIn = useMcpSignIn(teamId, signInServer, target !== null, onClose)

  /** Back to the form of the server just saved, where a later save updates it. */
  function editSaved() {
    setSigningIn(false)
    setAdvancedOpen(true)
  }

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
      // A backend without a public HTTPS address cannot sign anyone in.
      const redirectUri = queryClient.getQueryData(mcpOAuthCallbackQuery(teamId).queryKey)

      if (
        input.authType === 'oauth' &&
        server.oauthStatus !== 'connected' &&
        redirectUri !== null
      ) {
        setSaved(server)
        setDraft(draftOf(server))
        setSigningIn(true)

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

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={
        signInServer
          ? t('Sign in to {name}', { name: signInServer.name })
          : current === 'new'
            ? t('New MCP server')
            : t('Edit MCP server')
      }
      description={
        !signInServer
          ? t(
              'Remote MCP servers registered here can be selected in a conversation’s connector menu.',
            )
          : signIn.state.phase === 'ready'
            ? t(
                'The server is saved. Sign in to check that it works. Teammates sign in with their own accounts.',
              )
            : undefined
      }
      width={600}
      footer={
        signInServer ? (
          <McpSignInFooter
            state={signIn.state}
            onClose={onClose}
            onStart={() => void signIn.start()}
            onEdit={editSaved}
          />
        ) : (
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
        )
      }
    >
      {signInServer ? (
        <McpSignInBody teamId={teamId} state={signIn.state} onEnterClientId={editSaved} />
      ) : (
        <McpServerForm
          teamId={teamId}
          target={current}
          addedHere={target === 'new'}
          draft={draft}
          setDraft={setDraft}
          advancedOpen={advancedOpen}
          setAdvancedOpen={setAdvancedOpen}
        />
      )}
    </Modal>
  )
}
