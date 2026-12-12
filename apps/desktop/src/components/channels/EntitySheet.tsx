import { t } from '../../i18n'
import { answerDecision } from '../../views/inbox/useInbox'
import { useSessionInputRequests } from '../agent/summary/useSessionInputRequests'
import { Modal } from '../Modal'
import { Button } from '../ui/button'

import { AskedQuestion } from './AskedQuestion'
import { EntityRow } from './EntityRefs'

import type { Entity } from './EntityRefs'

/**
 * A to-do or Inbox card opened over the chat: quick, owner-only actions, so the
 * chat stays where it was. An Inbox card still open is answered here; any other
 * shows as it is now.
 */
export function EntitySheet({
  teamId,
  entity,
  onClose,
  onOpenTask,
}: {
  teamId: string
  entity: Entity
  onClose: () => void
  /** Opens the Task the object belongs to. */
  onOpenTask: (sessionId: string) => void
}) {
  const sessionId = entity.target.sessionId ?? null
  const { requests } = useSessionInputRequests(
    entity.kind === 'decision' && entity.status === 'pending' ? sessionId : null,
    teamId,
  )
  const request = requests.find((asked) => asked.inputRequest.id === entity.id)
  const ref = { kind: entity.kind, id: entity.id }

  return (
    <Modal
      open
      onClose={onClose}
      title={entity.kind === 'todo' ? t('Todo') : t('Inbox')}
      width={460}
      footer={
        sessionId && (
          <div className="flex justify-end px-5 py-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onClose()
                onOpenTask(sessionId)
              }}
            >
              {t('Open Task')}
            </Button>
          </div>
        )
      }
    >
      <div className="p-3">
        {request ? (
          <AskedQuestion
            request={request}
            teamId={teamId}
            fullBody
            onAnswer={(answer, requestId) => {
              void answerDecision(teamId, request.sessionId, requestId, answer)
              onClose()
            }}
          />
        ) : (
          <EntityRow teamId={teamId} entity={ref} />
        )}
      </div>
    </Modal>
  )
}
