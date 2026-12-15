/** A live Nuphos object a post points to (#6602): a to-do, Trigger, Inbox card, or Bot or Task. */
export type EntityRefKind = 'todo' | 'trigger' | 'decision' | 'thread'

export type EntityRef = { kind: EntityRefKind; id: string }

/**
 * What it is now, for the viewer. Missing and forbidden read the same, so a
 * ref says nothing about what the viewer may not see.
 */
export type ResolvedEntityRef = EntityRef &
  // A teammate's public Bot the viewer may not open still has its name.
  (
    | { accessible: false; bot?: true; name?: string }
    | {
        accessible: true
        title: string
        status: string
        /** A to-do's alarm while it is open, and when it was done. */
        dueAt?: string
        doneAt?: string
        /** A Trigger's schedule in words, and its next run while it runs. */
        scheduleLabel?: string
        nextRunAt?: string
        /** A Bot rather than a Task, and the agent a Task runs on. */
        bot?: boolean
        agentRuntime?: string
        /** The conversation it opens in, or belongs to. */
        target: { sessionId?: string }
      }
  )
