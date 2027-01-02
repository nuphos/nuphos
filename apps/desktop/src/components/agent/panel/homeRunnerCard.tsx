import { useEffect, useState } from 'react'

import { api } from '../../../api'
import { isNotFound } from '../../../api/errors'
import { t } from '../../../i18n'

import { PinCard } from './homePanelCard'
import { runnerCardBody, runnerOutput } from './homeRunnerState'

import type { HomeRunner } from '../../../types/team.ts'
import type { RunnerRead } from './homeRunnerState'

const REFRESH_MS = 60_000

async function readPin(teamId: string, { boardId, itemId }: HomeRunner): Promise<RunnerRead> {
  try {
    const board = (await api.teamBoardsList(teamId)).find((entry) => entry.id === boardId)

    if (!board) return { status: 'not_found' }
    const [items, runners] = await Promise.all([
      api.teamBoardItems(teamId, boardId),
      api.teamBoardRunners(teamId, boardId),
    ])

    return {
      status: 'ok',
      boardTitle: board.title,
      runner: runners.find((runner) => runner.id === itemId) ?? null,
      number: runners.findIndex((runner) => runner.id === itemId) + 1,
      item: items.find((item) => item.id === itemId) ?? null,
    }
  } catch (err) {
    return { status: isNotFound(err) ? 'not_found' : 'error' }
  }
}

/**
 * A Board runner pinned to the home page. It shows what the runner last wrote
 * and never runs it, so opening home costs a read, not a run.
 */
export function RunnerPinCard({
  teamId,
  pin,
  onUnpin,
  onGone,
  onOpenNuphosLink,
}: {
  teamId: string
  pin: HomeRunner
  onOpenNuphosLink?: (href: string) => boolean
  onUnpin: () => void
  onGone: () => void
}) {
  const [read, setRead] = useState<RunnerRead | null>(null)
  const { boardId, itemId } = pin

  useEffect(() => {
    let alive = true
    const refresh = () =>
      void readPin(teamId, { boardId, itemId }).then(
        // A failed read keeps whatever was already showing.
        (next) => alive && setRead((prev) => (next.status === 'error' && prev ? prev : next)),
      )

    refresh()
    const timer = setInterval(refresh, REFRESH_MS)

    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [teamId, boardId, itemId])

  const ok = read?.status === 'ok' ? read : null

  return (
    <PinCard
      body={runnerCardBody(read)}
      title={
        runnerOutput(ok?.item?.data)?.title ??
        (ok?.runner ? t('Panel {n}', { n: ok.number }) : t('Board panel'))
      }
      source={ok?.boardTitle ?? ''}
      openLabel={t('Open board')}
      openTitle={t('Open board')}
      onOpen={() =>
        onOpenNuphosLink?.(
          `/teams/${encodeURIComponent(teamId)}/boards/${encodeURIComponent(boardId)}`,
        )
      }
      onUnpin={onUnpin}
      onGone={onGone}
    />
  )
}
