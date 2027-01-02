import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { X } from 'lucide-react'
import { useDeferredValue, useEffect, useId, useMemo, useState } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { Highlight } from '../session-search/SearchResultRow'
import { Button } from '../ui/button'
import { IconButton } from '../ui/icon-button'
import { InputGroup, InputGroupInput } from '../ui/input-group'

import { timeGapLabel } from './chatTime'
import { openChannelAtPost } from './postJump'
import { searchablePosts, searchPosts } from './searchPosts'
import { showOlderPosts } from './useChannel'

import type { AgentConversationDetail } from '../../api'
import type { KeyboardEvent, RefObject } from 'react'

/** The most the backend sends at once. */
const PAGE = 1_000
/** How many results are drawn at first, and how many more each time they are asked for. */
const DRAWN = 100

/**
 * The chat's posts from its first one on. The chat on screen has only its latest, so the rest is
 * read page by page while there is something to look for, here rather than in the backend, which
 * cannot read an encrypted chat.
 */
function useHistory(
  teamId: string,
  channelId: string,
  detail: AgentConversationDetail,
  wanted: boolean,
) {
  const [end] = useState(
    detail.messagesFirstIndex ? detail.messagesFirstIndex + detail.messages.length : 0,
  )
  const history = useInfiniteQuery({
    queryKey: queryKeys.channelHistory(teamId, channelId),
    queryFn: ({ pageParam }) =>
      api.agentGetConversationMessages(channelId, { before: pageParam, limit: PAGE }, teamId),
    initialPageParam: end,
    getNextPageParam: (last) => last.firstIndex || undefined,
    enabled: wanted && end > 0,
    staleTime: Infinity,
    gcTime: 0,
  })
  const { data, hasNextPage, isFetching, isError, fetchNextPage } = history

  // `data` too: a page read within one render never shows as fetching.
  useEffect(() => {
    if (wanted && hasNextPage && !isFetching && !isError) void fetchNextPage()
  }, [wanted, hasNextPage, isFetching, isError, fetchNextPage, data])

  const messages = useMemo(
    () => [
      ...[...(data?.pages ?? [])].reverse().flatMap((page) => page.messages),
      ...detail.messages,
    ],
    [data, detail.messages],
  )

  return {
    messages,
    reading: isFetching || (hasNextPage && !isError),
    failed: isError,
    retry: () => void fetchNextPage(),
  }
}

/** ⌘F in a Bot chat or a group chat: looks for words in its whole history and goes to a post. */
export function ChannelSearch({
  teamId,
  channelId,
  detail,
  inputRef,
  onClose,
}: {
  teamId: string
  channelId: string
  detail: AgentConversationDetail
  inputRef: RefObject<HTMLInputElement | null>
  onClose: () => void
}) {
  const client = useQueryClient()
  const listId = useId()
  const [typed, setTyped] = useState('')
  const [selected, setSelected] = useState(0)
  const [drawn, setDrawn] = useState(DRAWN)
  const query = useDeferredValue(typed.trim())
  const { messages, reading, failed, retry } = useHistory(teamId, channelId, detail, query !== '')
  const posts = useMemo(() => searchablePosts(messages), [messages])
  const unreadable = useMemo(() => messages.some((message) => message.unreadable), [messages])
  const hits = useMemo(() => (query ? searchPosts(posts, query) : []), [posts, query])
  const shown = hits.slice(0, drawn)
  const optionId = (index: number) => `${listId}-${String(index)}`

  function open(index: number) {
    const hit = hits[index]

    if (!hit) return
    setSelected(index)
    showOlderPosts(client, teamId, channelId, messages)
    openChannelAtPost(channelId, hit.id)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      // Esc also cancels a reply being written; here it only closes the search.
      event.stopPropagation()
      onClose()
    } else if (event.key === 'Enter') {
      open(selected)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = Math.min(Math.max(selected + step, 0), Math.max(shown.length - 1, 0))

      setSelected(next)
      document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' })
    }
  }

  return (
    // Never as low as the middle of the chat, where the post it goes to lands.
    <div className="surface-raised titlebar-no-drag absolute right-3 top-full z-30 flex max-h-[35vh] w-[360px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-lg bg-agentCanvas text-[12px]">
      <InputGroup className="flex shrink-0 items-center gap-1 rounded-lg py-1 pl-2.5 pr-1">
        <InputGroupInput
          ref={inputRef}
          autoFocus
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={listId}
          aria-activedescendant={shown.length > 0 ? optionId(selected) : undefined}
          value={typed}
          placeholder={t('Find in conversation')}
          aria-label={t('Find in conversation')}
          className="text-main placeholder:text-tertiary"
          onChange={(event) => {
            setTyped(event.target.value)
            setSelected(0)
            setDrawn(DRAWN)
          }}
          onKeyDown={onKeyDown}
        />
        {hits.length > 0 && (
          <span className="px-1 tabular-nums text-tertiary">
            {selected + 1}/{hits.length}
          </span>
        )}
        <IconButton size="sm" label={t('Close find')} icon={<X />} onClick={onClose} />
      </InputGroup>
      {query && (
        <div className="min-h-0 overflow-y-auto scrollbar-thin px-1 pb-1">
          <div id={listId} role="listbox" aria-label={t('Find in conversation')}>
            {shown.map((hit, index) => (
              <div
                key={hit.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === selected}
                // Keeps the input focused, so the arrow keys go on from here.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => open(index)}
                className={clsx(
                  'cursor-pointer rounded-md px-2 py-1.5',
                  index === selected ? 'bg-state-selected' : 'hover:bg-state-hover',
                )}
              >
                <div className="flex items-baseline gap-2 text-tertiary">
                  <span className="min-w-0 flex-1 truncate">{hit.author}</span>
                  <span className="shrink-0 tabular-nums">{timeGapLabel(hit.at)}</span>
                </div>
                <div className="line-clamp-2 break-words text-[13px] text-main">
                  <Highlight text={hit.excerpt} query={query} />
                </div>
              </div>
            ))}
          </div>
          {hits.length > shown.length && (
            <Button variant="ghost" size="sm" onClick={() => setDrawn(drawn + DRAWN)}>
              {t('Show more')}
            </Button>
          )}
          <div role="status" className="px-2 text-tertiary">
            {reading && <div className="py-1.5">{t('Loading earlier messages…')}</div>}
            {failed && !reading && (
              <div className="flex items-center justify-between gap-2">
                {t('Could not load earlier messages')}
                <Button variant="ghost" size="sm" onClick={retry}>
                  {t('Retry')}
                </Button>
              </div>
            )}
            {!reading && !failed && hits.length === 0 && (
              <div className="py-1.5">{t('No matches')}</div>
            )}
            {unreadable && (
              <div className="py-1.5">
                {t('Some messages could not be decrypted, so they were not searched.')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
