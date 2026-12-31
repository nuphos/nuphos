import { useEffect, useState } from 'react'

import { api } from '../api'

import { TeamBoardHostError } from './teamBoardHost'
import { teamBoardItemLabel } from './teamBoardWake'

import type { TeamBoardWakeInput, TeamBoardWakeReceipt } from '../api/team-board-types'
import type { TeamBoardWakeAsk } from './teamBoardWake'

/** Long enough that a second click meant for the page cannot land on Confirm. */
const ARM_AFTER_MS = 600

/** A wake as the person is asked about it; confirming sends exactly this. */
type Proposal = TeamBoardWakeInput & { botName: string; itemLabels: string[] }
type Question = { proposal: Proposal; answer: PromiseWithResolvers<TeamBoardWakeReceipt> }

export type SentWake = { proposal: Proposal; receipt: TeamBoardWakeReceipt }

/** Asks the person about each wake their Board page requests, and sends the ones they confirm. */
export function useTeamBoardWake(teamId: string, boardId: string, canEdit: boolean) {
  // The question outlives its answer so the dialog keeps its text while it closes.
  const [question, setQuestion] = useState<Question | null>(null)
  const [open, setOpen] = useState(false)
  const [armed, setArmed] = useState(false)
  const [sent, setSent] = useState<SentWake | null>(null)

  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => setArmed(true), ARM_AFTER_MS)

    return () => clearTimeout(timer)
  }, [open])

  async function ask({ action, itemIds }: TeamBoardWakeAsk): Promise<TeamBoardWakeReceipt> {
    if (!canEdit) throw new TeamBoardHostError('forbidden', 'Viewers cannot wake a Bot.')
    const [target, items] = await Promise.all([
      api.teamBoardWakeTarget(teamId, boardId),
      api.teamBoardItems(teamId, boardId),
    ])
    const itemLabels = itemIds.map((id) => {
      const item = items.find((each) => each.id === id)

      if (!item) throw new TeamBoardHostError('not_found', 'Item not found')

      return teamBoardItemLabel(item)
    })
    const answer = Promise.withResolvers<TeamBoardWakeReceipt>()
    const proposal = { ...target, requestId: crypto.randomUUID(), action, itemIds, itemLabels }

    setQuestion({ proposal, answer })
    setArmed(false)
    setOpen(true)

    return answer.promise
  }

  /** A failed send keeps the question open; trying again repeats the same request. */
  async function confirm() {
    if (!question) return
    const { requestId, botId, action, itemIds } = question.proposal
    const receipt = await api.teamBoardWake(teamId, boardId, { requestId, botId, action, itemIds })

    setSent({ proposal: question.proposal, receipt })
    question.answer.resolve(receipt)
  }

  function close() {
    setOpen(false)
    // Does nothing once confirmed.
    question?.answer.reject(new TeamBoardHostError('cancelled', 'The wake was not confirmed.'))
  }

  return {
    ask,
    proposal: question?.proposal,
    open,
    armed,
    confirm,
    close,
    sent,
    dismissSent: () => setSent(null),
  }
}
