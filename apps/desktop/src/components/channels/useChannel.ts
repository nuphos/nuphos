import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useContext, useEffect } from 'react'

import { api } from '../../api.ts'
import { WorkspaceTabContext } from '../../hooks/useWorkspaceTab.ts'
import { useChatSwitchShown } from '../../lib/chatSwitchTiming.ts'
import { getRuntimeStates } from '../../lib/agentRuntimeStates.ts'
import { onChatTitleChanged } from '../../lib/chatTitleEvents.ts'
import { queryKeys } from '../../lib/query/keys.ts'
import { prefetchTask } from '../agent/panel/taskTranscript.ts'

import { pushed, useAgentChanges, usePushed } from './agentChanges.ts'
import { channelRevision } from './channelRevision.ts'
import { listedConversation } from './channelShared.ts'
import { dropPostJump, usePostJump } from './postJump.ts'

import type {
  AgentConversation,
  AgentConversationDetail,
  AgentPersistedMessage,
  ChannelAgent,
} from '../../api'
import type { QueryClient, QueryState } from '@tanstack/react-query'

// While the push of changes is not up (agentChanges.ts).
const POLL_MS = 4_000
// With the push up, a chat with Bots in it still reads who is here this often: no push says
// that a Bot's computer came back, only the presence its agents list carries (#6843).
const PRESENCE_MS = 10_000
// While a Bot answers the chat, and just after a post that may wake one: a member who cannot
// read the Bot's own session hears of its turn only from that list, so they read it closely.
// Whoever has every Bot's state themselves, as an owner in a chat with their Bot, does not.
const WORKING_MS = 2_000
const WAKE_WINDOW_MS = 20_000
const RETRY_MAX_MS = 60_000

type Own = { has: (sessionId: string) => boolean }
const TAIL = 200
// The most the backend sends at once, read for a link to a post further back than TAIL.
const DEEP_TAIL = 1_000
/** The channels on screen that a link or a search opened at such a post, until they are left. */
const deep = new Set<string>()
/** How many views of each channel are on screen. */
const views = new Map<string, number>()

type Channel = {
  detail: AgentConversationDetail
  agents: ChannelAgent[]
  revision: string
  /** How many posts the read asked for. */
  tail: number
}

/** The chat with the posts of `older` that come before its first one in front. */
function withOlder(detail: AgentConversationDetail, older: AgentPersistedMessage[]) {
  const first = older.findIndex((message) => message.id === detail.messages[0]?.id)

  if (first < 1) return detail

  return {
    ...detail,
    messages: [...older.slice(0, first), ...detail.messages],
    messagesFirstIndex: Math.max(0, (detail.messagesFirstIndex ?? 0) - first),
  }
}

/** Shows posts read from further back above the chat's own, and keeps them until the chat is left. */
export function showOlderPosts(
  client: QueryClient,
  teamId: string,
  channelId: string,
  older: AgentPersistedMessage[],
) {
  deep.add(channelId)
  client.setQueryData<Channel>(
    queryKeys.channel(teamId, channelId),
    (last) => last && { ...last, detail: withOlder(last.detail, older) },
  )
}

/**
 * Who is here on every load, since their presence changes without the chat. With a copy on
 * hand, a cheap probe next to it and the rest only when it shows a change. A copy known to be
 * behind (a push or a post changed the chat, see refreshChannel) skips the probe.
 */
export async function loadChannel(client: QueryClient, teamId: string, channelId: string) {
  const last = client.getQueryData<Channel>(queryKeys.channel(teamId, channelId))
  const tail = deep.has(channelId) ? DEEP_TAIL : TAIL
  const all = () => api.agentGetConversation(channelId, teamId, { tail, runtimeState: 'omit' })
  const probe = () =>
    api.agentGetConversation(channelId, teamId, { tail: 1, messages: 'omit', runtimeState: 'omit' })
  const [read, listed] = await Promise.all([
    last?.revision ? probe() : all(),
    api.agentListChannelAgents(channelId, teamId),
  ])

  // As it is now: showOlderPosts may have added to it while this read was out.
  const current = () => client.getQueryData<Channel>(queryKeys.channel(teamId, channelId)) ?? last

  if (last?.revision === channelRevision(read))
    return { ...last, detail: current()?.detail ?? last.detail, agents: listed.agents }
  const fresh = last?.revision ? await all() : read
  const detail = deep.has(channelId) ? withOlder(fresh, current()?.detail.messages ?? []) : fresh

  return { detail, agents: listed.agents, revision: channelRevision(fresh), tail }
}

/** Loads a Bot chat before it is opened, so it opens from memory. */
export function prefetchChannel(client: QueryClient, teamId: string, channelId: string) {
  void loadChannelAhead(client, teamId, channelId)
}

/** {@link prefetchChannel}, for a caller that waits until the chat is in memory. */
export async function loadChannelAhead(client: QueryClient, teamId: string, channelId: string) {
  const queryKey = queryKeys.channel(teamId, channelId)

  // One that failed (a chat left or deleted) is read again only when it is opened.
  if (client.getQueryState(queryKey)?.status === 'error') return
  await client
    .query({
      queryKey,
      queryFn: () => loadChannel(client, teamId, channelId),
      gcTime: Infinity,
      retry: false,
    })
    .catch(() => {})
}

/**
 * The three most recent Bot chats and Tasks, loaded once the sidebar lists them and the team's push is up,
 * so they open from memory and stay current: one loaded before the push could miss a change.
 * Following starts here, as the app opens, not with the first chat.
 */
export function usePrefetchRecentChannels(teamId: string, listed: AgentConversation[] | undefined) {
  const client = useQueryClient()
  const loaded = listed !== undefined

  useAgentChanges(teamId)
  const up = usePushed(teamId)

  useEffect(() => {
    if (!loaded || !up) return
    const rows = [
      ...(client.getQueryData<AgentConversation[]>(queryKeys.agentSessions(teamId)) ?? []),
    ].sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
    const recent = (channel: boolean) =>
      rows.filter((row) => (row.kind === 'channel') === channel).slice(0, 3)

    for (const row of recent(true)) prefetchChannel(client, teamId, row.sessionId)
    for (const row of recent(false)) prefetchTask(client, teamId, row.sessionId)
  }, [client, teamId, loaded, up])
}

/** After a post or an agent change, from any pane showing the channel: fetch it all now. */
export function refreshChannel(client: QueryClient, teamId: string, channelId: string) {
  const queryKey = queryKeys.channel(teamId, channelId)

  client.setQueryData<Channel>(queryKey, (last) => last && { ...last, revision: '' })

  return client.invalidateQueries({ queryKey, exact: true })
}

/** While failing, wait longer the longer it has failed: by how long since the last success,
 *  or for a channel that never loaded, by how many times it failed (8, 16, 32, then 60 s). */
export function channelRetryMs(state: QueryState<Channel>): number {
  if (state.status !== 'error') return POLL_MS
  // From timestamps fixed per attempt: a rerender re-arms the timer whenever this changes.
  const failingFor = state.dataUpdatedAt
    ? state.errorUpdatedAt - state.dataUpdatedAt
    : POLL_MS * 2 ** state.errorUpdateCount

  return Math.min(RETRY_MAX_MS, Math.max(2 * POLL_MS, failingFor))
}

/**
 * Where the backend pushes changes, only a chat with Bots in it polls, for their presence:
 * closely while a Bot whose state the viewer cannot read themselves answers it, or a post is
 * fresh enough to have woken one. `own` is the sessions whose state the viewer has.
 */
export function presencePollMs(
  state: QueryState<Channel>,
  { own = getRuntimeStates(), now = Date.now() }: { own?: Own; now?: number } = {},
) {
  const { agents = [], detail } = state.data ?? {}
  const unread = agents.filter((agent) => !own.has(agent.sessionId))
  // A post dated after this computer's clock says nothing of how long ago it was made.
  const since = now - Date.parse(detail?.transcriptUpdatedAt ?? '')
  const fresh = since >= 0 && since < WAKE_WINDOW_MS
  const close = unread.some((agent) => agent.runtimeState) || (unread.length > 0 && fresh)
  const every = close ? WORKING_MS : PRESENCE_MS

  return agents.length ? every : false
}

/**
 * Reads further back for a post a link opens the channel at, where the copy on hand lacks it.
 * One not there either is dropped, and the channel opens at its bottom.
 */
function useReadBackToPost(
  teamId: string,
  channelId: string,
  data: Channel | undefined,
  onScreen: boolean,
) {
  const client = useQueryClient()
  const postId = usePostJump(channelId)

  useEffect(() => {
    if (!postId || !data || data.detail.messages.some((message) => message.id === postId)) return
    if (!deep.has(channelId)) {
      deep.add(channelId)
      void refreshChannel(client, teamId, channelId)
    } else if (data.tail === DEEP_TAIL && data.revision) dropPostJump(channelId)
  }, [client, teamId, channelId, postId, data])

  useEffect(
    () => () => {
      deep.delete(channelId)
    },
    [channelId],
  )

  // Left before the post was reached, by closing the chat or for another page that hides it: the
  // next plain open is not a link to it. Not when another view of the chat is on screen, such as
  // the one the link just opened in its place.
  useEffect(() => {
    if (!onScreen) return
    views.set(channelId, (views.get(channelId) ?? 0) + 1)

    return () => {
      views.set(channelId, (views.get(channelId) ?? 1) - 1)
      queueMicrotask(() => {
        if (views.get(channelId)) return
        views.delete(channelId)
        dropPostJump(channelId)
      })
    }
  }, [channelId, onScreen])
}

/**
 * A channel's messages and agents, read again when the backend says it changed (or polled
 * from a backend that predates that), and polled for its Bots' presence. A failing channel
 * backs off, longer the longer it has failed.
 */
export function useChannel(teamId: string, channelId: string, visible = true) {
  const client = useQueryClient()

  useAgentChanges(teamId)
  // A background workspace tab stays mounted but hidden; outside any tab, the pane is on screen.
  const tab = useContext(WorkspaceTabContext)
  const { data } = useQuery({
    queryKey: queryKeys.channel(teamId, channelId),
    queryFn: () => loadChannel(client, teamId, channelId),
    enabled: tab ? tab.isActive : true,
    retry: false,
    // Kept for as long as the app runs: a chat opened an hour ago opens from memory too.
    gcTime: Infinity,
    // Where the backend pushes changes, a poll only for presence; a failing read still retries.
    refetchInterval: (query) =>
      query.state.status !== 'error' && pushed(teamId)
        ? presencePollMs(query.state)
        : channelRetryMs(query.state),
  })

  useReadBackToPost(teamId, channelId, data, visible && (tab?.isActive ?? true))

  const refresh = useCallback(
    () => void refreshChannel(client, teamId, channelId),
    [client, teamId, channelId],
  )

  // Renamed from its header or its sidebar row: read again for the new name.
  useEffect(
    () =>
      onChatTitleChanged((change) => {
        if (change.teamId === teamId && change.sessionId === channelId) refresh()
      }),
    [teamId, channelId, refresh],
  )

  const detail = data?.detail ?? null

  useChatSwitchShown(channelId, 'bot', detail !== null)

  // Until the chat loads, the sidebar's row says its name and its Bot, so the header and
  // the composer open as they will stay.
  return {
    detail,
    chat: detail ?? listedConversation(teamId, channelId),
    agents: data?.agents ?? [],
    refresh,
  }
}
