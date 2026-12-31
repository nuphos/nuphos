import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'

import { api } from '../api'
import { ACTION_GAP_MS, userIsActingOn } from '../components/agent/artifacts/artifactSandbox'
import { VISUALIZE_FRAME_NAME } from '../components/agent/visualize/visualizeFrameName'
import { useStableCallback } from '../hooks/useStableCallback'

import { createTeamBoardHost } from './teamBoardHost'
import {
  readTeamBoardLink,
  readTeamBoardRequest,
  TEAM_BOARD_FRAME_SANDBOX,
  teamBoardSrcDoc,
} from './teamBoardSandbox'
import { createTeamBoardWake } from './teamBoardWake'

import type { TeamBoardReply } from './teamBoardHost'
import type { TeamBoardRequest } from './teamBoardSandbox'
import type { TeamBoardWakeAsk } from './teamBoardWake'
import type { TeamBoardItem } from '../api'

function boardMessageHandler(
  port: MessagePort,
  answer: (request: TeamBoardRequest) => Promise<TeamBoardReply>,
) {
  return (message: MessageEvent<unknown>) => {
    const request = readTeamBoardRequest(message.data)

    if (request) void answer(request).then((reply) => port.postMessage(reply))
  }
}

/**
 * A board's page in its sandbox. It talks to the host only through one MessagePort handed over
 * after each load with a per-document nonce; its board's changes are sent down the same port.
 */
export function TeamBoardFrame({
  teamId,
  boardId,
  title,
  html,
  items,
  theme,
  onWake,
}: {
  teamId: string
  boardId: string
  title: string
  html: string
  items: TeamBoardItem[] | undefined
  theme: 'light' | 'dark'
  /** Asks the person about a wake the page requests; settles with their answer. */
  onWake: (wake: TeamBoardWakeAsk) => Promise<unknown>
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const port = useRef<MessagePort | null>(null)
  // A fresh nonce for each document the frame loads.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nonce = useMemo(() => crypto.randomUUID(), [html])
  const srcDoc = useMemo(() => teamBoardSrcDoc(html, nonce), [html, nonce])
  const ask = useStableCallback(onWake)
  const isUserActing = useStableCallback(() => userIsActingOn(frame.current))
  const host = useMemo(() => {
    const wake = createTeamBoardWake({ ask, isUserActing })

    return createTeamBoardHost({ teamId, boardId, api, wake })
  }, [ask, isUserActing, teamId, boardId])
  const answer = useStableCallback(host)
  const currentTheme = useStableCallback(() => theme)
  const lastOpen = useRef(0)

  useLayoutEffect(() => {
    const connect = (event: MessageEvent<{ nuphosBoardReady?: unknown } | null>) => {
      const win = frame.current?.contentWindow

      if (
        !win ||
        event.source !== win ||
        event.origin !== 'null' ||
        event.data?.nuphosBoardReady !== nonce
      )
        return
      port.current?.close()
      const channel = new MessageChannel()

      port.current = channel.port1
      channel.port1.onmessage = boardMessageHandler(channel.port1, answer)
      // A sandboxed srcdoc frame has an opaque origin, so no origin can be named;
      // the nonce and the transferred port bind the channel to this document.
      // eslint-disable-next-line sonarjs/post-message
      win.postMessage({ nuphosBoard: nonce, boardId, theme: currentTheme() }, '*', [channel.port2])
    }

    window.addEventListener('message', connect)

    return () => {
      window.removeEventListener('message', connect)
      port.current?.close()
      port.current = null
    }
  }, [answer, boardId, currentTheme, nonce])
  useEffect(() => {
    port.current?.postMessage({ type: 'theme', theme })
  }, [theme])
  useEffect(() => {
    if (items) port.current?.postMessage({ type: 'change', items })
  }, [items])
  // A link the user clicked in the page goes to their browser, like a link in a reply: the main
  // window's open handler refuses a new window and passes the URL to the OS.
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const win = frame.current?.contentWindow
      const url = win && event.source === win ? readTeamBoardLink(event.data, nonce) : null
      const now = Date.now()

      if (!url || !userIsActingOn(frame.current) || now - lastOpen.current < ACTION_GAP_MS) return
      lastOpen.current = now
      window.open(url, '_blank', 'noopener')
    }

    // The page has an opaque origin, so `receive` checks the sender's window instead.
    // eslint-disable-next-line sonarjs/post-message
    window.addEventListener('message', receive)

    return () => window.removeEventListener('message', receive)
  }, [nonce])

  return (
    // A new page gets a new frame: swapping srcdoc while the old page is still loading can leave
    // the new one blank.
    <iframe
      key={nonce}
      ref={frame}
      name={VISUALIZE_FRAME_NAME}
      title={title}
      srcDoc={srcDoc}
      sandbox={TEAM_BOARD_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      style={{ colorScheme: theme }}
      className="block h-full w-full flex-1 border-0 bg-white"
    />
  )
}
