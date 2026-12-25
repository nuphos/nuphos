import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { toGraphemes } from '../../lib/graphemes'

import { agentSessionsQuery } from './agentSessions'
import { freshBotPosts, seenActivity } from './botPostNotice'

import type { SeenActivity } from './botPostNotice'

// A hidden window does not poll the sidebar's list, and that is when a notification matters most.
const POLL_MS = 10_000
// As long as the phone's push.
const BODY_CHARS = 180

/** Tells the viewer, through a system notification, when a Bot posts in a chat they watch. */
export function useBotPostNotifications(teamId: string) {
  const { data: rows } = useQuery({
    ...agentSessionsQuery(teamId),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: true,
    // A retry would pause until the window is focused; the next poll is the retry.
    retry: false,
  })
  const seen = useRef<{ teamId: string; activity: SeenActivity } | null>(null)

  useEffect(() => {
    if (!rows) return
    const known = seen.current?.teamId === teamId ? seen.current.activity : null

    for (const { chat, speaker } of freshBotPosts(known, rows)) {
      void api
        .agentNotifyBotPost({
          activitySeq: chat.activitySeq ?? 0,
          title: chat.group && chat.title ? `${speaker} · ${chat.title}` : speaker,
          body: toGraphemes(chat.lastMessage?.text || t('Attachment'))
            .slice(0, BODY_CHARS)
            .join(''),
          sessionId: chat.sessionId,
          teamId,
        })
        .catch(() => {
          // Best effort: the chat still shows unread.
        })
    }
    seen.current = { teamId, activity: seenActivity(known, rows) }
  }, [rows, teamId])
}
