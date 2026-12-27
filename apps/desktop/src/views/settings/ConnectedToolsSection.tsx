import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { SkeletonReveal } from '../../components/SkeletonReveal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { useConnectedToolsQuery } from '../../lib/query/account'
import { queryKeys } from '../../lib/query/keys'

import { connectedToolRows } from './connectedToolsPresentation'
import { LoadFailed, SubSectionHeader } from './shared'

import type { ConnectedTool } from '../../types'
import type { ConnectedToolRow } from './connectedToolsPresentation'

/** The AI tools connected to the account over MCP, below its signed-in devices. */
export function ConnectedToolsSection() {
  const listed = useConnectedToolsQuery()
  const code = listed.error ? parseAtlasError(listed.error).code : undefined

  // A backend from before this list, or a credential that may not read it: the
  // devices above say what to do about that one.
  if (code === 'route_not_found' || code === 'session_required') return null
  const ready = listed.data !== undefined
  const rows = connectedToolRows(listed.data ?? [])

  return (
    <section className="mt-10">
      <SubSectionHeader
        title={t('Connected AI tools')}
        description={t(
          'AI tools that can use your Nuphos account. Unused connections end after 30 days.',
        )}
      />
      {listed.isError && !ready ? (
        <LoadFailed
          message={t('Couldn’t load your connected AI tools.')}
          onRetry={() => void listed.refetch()}
        />
      ) : (
        <SkeletonReveal
          ready={ready}
          skeleton={
            <div aria-busy="true" className="space-y-2">
              <div className="h-[60px] rounded-lg bg-state-selected" />
              <div className="h-[60px] rounded-lg bg-state-selected" />
            </div>
          }
        >
          {rows.length > 0 ? (
            <ul className="space-y-2">
              {rows.map((row) => (
                <ToolRow key={row.id} row={row} />
              ))}
            </ul>
          ) : (
            <p className="rounded-lg bg-surface-raised px-4 py-3.5 text-[13px] text-main">
              {t('No connected AI tools')}
            </p>
          )}
        </SkeletonReveal>
      )}
    </section>
  )
}

function ToolRow({ row }: { row: ConnectedToolRow }) {
  const { name, place, connected, lastUsed } = row
  const [confirming, setConfirming] = useState(false)
  const disconnect = useMutation({
    mutationFn: async () => {
      try {
        await api.atlasDisconnectTool(row.id)
      } catch (err) {
        // Already gone, which is what was asked for.
        if (parseAtlasError(err).code !== 'not_found') throw err
      }
    },
    onSuccess: (_result, _vars, _context, { client }) => {
      client.setQueryData<ConnectedTool[]>(queryKeys.connectedTools(), (tools) =>
        tools?.filter((tool) => tool.id !== row.id),
      )
      toast.success(t('Disconnected {name}', { name }))
    },
    onError: (err) => toast.apiError(t('Couldn’t disconnect {name}. Try again.', { name }), err),
    onSettled: (_result, _error, _vars, _context, { client }) =>
      client.invalidateQueries({ queryKey: queryKeys.connectedTools() }),
  })

  return (
    <li className="flex items-center gap-4 rounded-lg border border-line-control/70 bg-surface px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-main">{name}</p>
        <p className="mt-0.5 text-[12.5px] text-tertiary">
          {[
            place,
            connected
              ? t('Connected {date}', { date: connected })
              : t('Connection date unknown'),
            t('Last used {when}', { when: lastUsed }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={disconnect.isPending}
        onClick={() => setConfirming(true)}
      >
        {disconnect.isPending ? t('Disconnecting…') : t('Disconnect')}
      </Button>
      <ConfirmDialog
        open={confirming}
        title={t('Disconnect {name}?', { name })}
        description={
          <>
            <p>
              {connected
                ? t(
                    'Connected {date}, last used {when}. It has to sign in again before it can use your account. Your devices and other AI tools aren’t affected.',
                    { date: connected, when: lastUsed },
                  )
                : t(
                    'Last used {when}. It has to sign in again before it can use your account. Your devices and other AI tools aren’t affected.',
                    { when: lastUsed },
                  )}
            </p>
            <p className="mt-3">
              {t('Tasks it already started keep running, and webhooks it created stay.')}
            </p>
          </>
        }
        confirmLabel={t('Disconnect')}
        destructive
        // The row shows the progress and a toast the outcome, so the dialog just closes.
        onConfirm={() => disconnect.mutate()}
        onClose={() => setConfirming(false)}
      />
    </li>
  )
}
