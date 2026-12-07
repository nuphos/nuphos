import { ArtifactToolPart } from '../artifacts/ArtifactCard'
import { PermissionGrantCard } from '../PermissionGrantCard'

import { extractProposalIdFromOutput } from './applyEvent'
import { DecisionToolPart } from './ConnectCard'
import { SettingsChangeCard } from './SettingsChangeCard'
import { isSettingsChangePart } from './settingsChanges'
import { ThreadBadge } from './ThreadBadge'
import { isThreadBadgePart } from './threadBadges'
import { ChartToolPart } from './toolParts'
import { isDecisionCardPart } from './toolRuns'
import { TriggerCard } from './TriggerCard'
import { isTriggerCardPart } from './triggerCards'

import type { OpenLink } from './LocalUrlChip'
import type { ToolPart } from './parts'
import type { ReactElement } from 'react'

export type CardContext = {
  teamId: string | undefined
  /** The chat the card is shown in. */
  sessionId: string | undefined
  onOpen: OpenLink | undefined
  now: number
  /** The viewer may answer questions, including through the server queue. */
  canReply: boolean
  /** Viewer may approve permission-grant proposals. */
  canApprove: boolean
}

/** Tool calls the transcript shows as a card of their own instead of a tool row. */
export function renderCardToolPart(
  part: ToolPart,
  key: string,
  { teamId, sessionId, onOpen, now, canReply, canApprove }: CardContext,
): ReactElement | null {
  if (isThreadBadgePart(part)) {
    return <ThreadBadge key={key} part={part} teamId={teamId} onOpen={onOpen} />
  }
  if (isTriggerCardPart(part)) {
    return (
      <TriggerCard key={key} part={part} teamId={teamId} sessionId={sessionId} onOpen={onOpen} />
    )
  }
  if (isSettingsChangePart(part)) return <SettingsChangeCard key={key} part={part} />
  if (part.toolName === 'render_chart') {
    return <ChartToolPart key={key} part={part} now={now} teamId={teamId} onOpen={onOpen} />
  }
  if (part.toolName === 'render_artifact') {
    return <ArtifactToolPart key={key} part={part} now={now} teamId={teamId} onOpen={onOpen} />
  }
  if (isDecisionCardPart(part)) {
    return <DecisionToolPart key={key} part={part} now={now} teamId={teamId} canReply={canReply} />
  }
  if (part.toolName === 'propose_permission_grant') {
    const proposalId = extractProposalIdFromOutput(part.output)

    // No proposalId yet (still streaming) or the tool errored: the generic tool view.
    if (proposalId) {
      return (
        <PermissionGrantCard
          key={key}
          proposalId={proposalId}
          teamId={teamId}
          canApprove={canApprove}
          toolCallId={part.toolCallId}
        />
      )
    }
  }

  return null
}
