import os from 'node:os'
import { basename } from 'node:path'

import { spawn } from 'node-pty'

import { onPageGone } from './page-owner.ts'
import { userShell } from './shell-env.ts'

import type { LocalTerminalEvent } from '../src/api/local-terminal-types.ts'
import type { WebContents } from 'electron'
import type { IPty } from 'node-pty'

type TerminalSession = {
  owner: WebContents
  pty: IPty
  shell: string
  /** Output so far, so a view that remounted can replay what it missed. */
  events: LocalTerminalEvent[]
  bufferedBytes: number
  /** A view already replayed this output, so its terminal queries were answered. */
  replayed: boolean
  exited: boolean
  /** The conversation whose dock holds this tab; its agent may operate the shell. */
  conversationId?: string
  release: () => void
}

export function isIdleShell(name: string, shell: string): boolean {
  const processName = basename(name)
    .replace(/^-/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()

  return (
    processName ===
      basename(shell)
        .replace(/\.exe$/i, '')
        .toLowerCase() ||
    ['sh', 'bash', 'zsh', 'fish', 'dash', 'powershell', 'pwsh', 'cmd'].includes(processName)
  )
}

export function terminalSize(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(2, Math.min(500, Math.floor(value))) : fallback
}

/** What the shell for one terminal id starts with: a home to work in, extra environment, a first command. */
export type TerminalLaunch = { cwd: string; env: Record<string, string>; input: string }

/** Sessions never outlive the renderer that owns them. */
export class LocalTerminalSessions {
  private sessions = new Map<string, TerminalSession>()
  private launches = new Map<string, TerminalLaunch>()

  /** The next shell started under `id` begins like this; the main process decides it, never a view. */
  prepare(id: string, launch: TerminalLaunch): void {
    this.launches.set(id, launch)
  }

  has(owner: WebContents, id: string): boolean {
    return this.sessions.get(id)?.owner === owner
  }

  /**
   * Opens the shell for `id` — the dock tab that owns it — or returns the one
   * already running under that id. Idempotent on purpose: the view is unmounted
   * and remounted whenever its session leaves and re-enters the main pane, and
   * re-mounting must find the same shell rather than spawn another.
   */
  start(
    owner: WebContents,
    id: string,
    cols: number,
    rows: number,
    cwd = os.homedir(),
    conversationId?: string,
  ): { id: string; shell: string } {
    if (typeof id !== 'string' || !id || id.length > 200) {
      throw new Error('Invalid terminal id.')
    }
    if (this.sessions.has(id)) return { id, shell: this.owned(owner, id).shell }
    if (Array.from(this.sessions.values()).filter((s) => s.owner === owner).length >= 32) {
      throw new Error('Close an existing terminal before opening another one (32 maximum).')
    }
    const launch = this.launches.get(id)

    this.launches.delete(id)
    const shell = process.platform === 'win32' ? 'powershell.exe' : userShell()
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    )

    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    const pty = spawn(shell, process.platform === 'win32' ? ['-NoLogo'] : ['-l'], {
      name: 'xterm-256color',
      cols: terminalSize(cols, 80),
      rows: terminalSize(rows, 24),
      cwd: launch?.cwd ?? cwd,
      env: {
        ...env,
        ...launch?.env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        TERM_PROGRAM: 'Nuphos',
      },
    })

    if (launch) pty.write(launch.input)
    const session: TerminalSession = {
      owner,
      pty,
      shell,
      events: [],
      bufferedBytes: 0,
      replayed: false,
      exited: false,
      conversationId,
      release: onPageGone(owner, () => this.close(owner, id)),
    }

    this.sessions.set(id, session)
    pty.onData((data) => this.send(session, { id, type: 'data', data }))
    pty.onExit(({ exitCode }) => {
      session.exited = true
      this.send(session, { id, type: 'exit', code: exitCode })
    })

    return { id, shell }
  }

  private send(session: TerminalSession, event: LocalTerminalEvent) {
    session.events.push(event)
    session.bufferedBytes += event.type === 'data' ? event.data.length : 0
    while (session.bufferedBytes > 256 * 1024 && session.events.length > 1) {
      const oldest = session.events.shift()

      if (oldest?.type === 'data') session.bufferedBytes -= oldest.data.length
    }
    if (!session.owner.isDestroyed()) session.owner.send('local-terminal:event', event)
  }

  private owned(owner: WebContents, id: string): TerminalSession {
    const session = this.sessions.get(id)

    if (session?.owner !== owner)
      throw new Error('Terminal session is not available in this window.')

    return session
  }

  /** Query live PTYs, including ones whose dock view is currently unmounted. */
  processes(owner: WebContents): { id: string; name: string }[] {
    const result: { id: string; name: string }[] = []

    for (const [id, session] of this.sessions) {
      if (session.owner !== owner || session.exited) continue
      // node-pty reports no name while the foreground process is changing.
      const name = (session.pty.process as string | undefined)?.trim()

      if (!name || isIdleShell(name, session.shell)) continue
      result.push({ id, name: name.slice(0, 120) })
    }

    return result
  }

  replay(owner: WebContents, id: string): void {
    const session = this.owned(owner, id)
    const end = { id, type: 'replayed', resumed: session.replayed } as const

    session.replayed = true
    // The end marker shares the event channel so it arrives after the replayed
    // data; the invoke's own reply can overtake them.
    for (const event of [...session.events, end]) {
      if (!owner.isDestroyed()) owner.send('local-terminal:event', event)
    }
  }

  input(owner: WebContents, id: string, data: string): void {
    const session = this.owned(owner, id)

    if (typeof data !== 'string' || data.length > 1024 * 1024)
      throw new Error('Invalid terminal input.')
    if (!session.exited) session.pty.write(data)
  }

  /** The terminals in a conversation's dock, whoever opened them. */
  agentList(conversationId: string) {
    return [...this.sessions]
      .filter(([, session]) => session.conversationId === conversationId)
      .map(([terminalId, session]) => ({ terminalId, exited: session.exited }))
  }

  agentRequest(id: string, conversationId: string, data?: string) {
    const session = this.sessions.get(id)

    if (!session) throw new Error('Terminal is no longer available.')

    if (session.conversationId !== conversationId)
      throw new Error('Terminal belongs to another conversation.')
    if (data !== undefined) {
      if (session.exited) throw new Error('Terminal has exited.')
      if (data.length > 65536) throw new Error('Terminal input is too large.')
      session.pty.write(data)
    }

    const output = session.events
      .filter((e) => e.type === 'data')
      .map((e) => e.data)
      .join('')

    return {
      terminalId: id,
      output: output.slice(-65536),
      outputIsRecentSnapshot: true,
      exited: session.exited,
    }
  }

  resize(owner: WebContents, id: string, cols: number, rows: number): void {
    const session = this.owned(owner, id)

    if (!session.exited) session.pty.resize(terminalSize(cols, 80), terminalSize(rows, 24))
  }

  close(owner: WebContents, id: string): void {
    if (!this.sessions.has(id)) return
    const session = this.owned(owner, id)

    this.sessions.delete(id)
    session.release()
    // Hang up the terminal the way closing a window does. kill() only sends
    // SIGHUP and keeps the pty open, so a shell that does not act on it lives
    // on and holds this process open. destroy() is missing from IPty's types.
    if (!session.exited) (session.pty as IPty & { destroy(): void }).destroy()
  }

  closeAll(): void {
    for (const [id, session] of this.sessions) this.close(session.owner, id)
  }
}

export const localTerminals = new LocalTerminalSessions()
