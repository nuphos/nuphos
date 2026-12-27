import type { LiveToolOutput } from '../../../lib/liveToolOutput'
import type { RuntimeExecution } from '../../../lib/runtimeExecution'
import type { SessionDesktop, SessionDesktops } from '../../../lib/sessionDesktops'

export type ShellEntry = {
  id: string
  terminalId: string
  command: string
  output: string
  /** A background task with no terminal: a name, nothing to expand. */
  task?: boolean
}

function liveOutputText(live: LiveToolOutput | undefined): string {
  if (!live) return ''

  return [live.stdout, live.stderr].filter(Boolean).join('\n')
}

/**
 * Work still running in the latest runtime snapshot: terminals, then background
 * tasks that are not a terminal already listed, in wire order. Live output comes
 * from ephemeral SSE `tool-output-delta` frames, falling back to `terminal.output`
 * for older runtimes that still populate it.
 */
export function shellsFromRuntimeState(
  snapshot: RuntimeExecution | undefined,
  liveOutputs?: ReadonlyMap<string, LiveToolOutput>,
): ShellEntry[] {
  const shells = (snapshot?.tools ?? []).flatMap((tool) =>
    tool.terminal?.status === 'running'
      ? [
          {
            id: tool.id,
            terminalId: tool.terminal.terminalId,
            command: tool.terminal.command ?? '',
            output: liveOutputText(liveOutputs?.get(tool.id)) || (tool.terminal.output ?? ''),
          },
        ]
      : [],
  )
  const listed = new Set(shells.map((shell) => shell.id))
  const tasks = Object.values(snapshot?.asyncTasks ?? {}).flatMap((task) =>
    ['completed', 'failed', 'cancelled', 'stopped'].includes(task.state) ||
    (task.toolCallId && listed.has(task.toolCallId))
      ? []
      : [{ id: task.id, terminalId: '', command: task.name ?? task.id, output: '', task: true }],
  )

  return [...shells, ...tasks]
}

/** This session's desktops, by display, machine and the title the backend gives them, in wire order. */
export function desktopsFromRuntimeState(snapshot: RuntimeExecution | undefined): SessionDesktop[] {
  return (snapshot?.tools ?? []).flatMap((tool) =>
    tool.desktop
      ? [
          {
            display: tool.desktop.display,
            title: tool.title ?? `:${String(tool.desktop.display)}`,
            deviceId: tool.desktop.deviceId,
          },
        ]
      : [],
  )
}

/**
 * What the dock gets for a conversation: its desktops, and "Desktop" only for its owner, the one
 * the Box admits, where it can claim one or already holds one: New Tab is the way to its tab.
 */
export function sessionDesktopsOf(
  teamId: string,
  tab: { runtimeState?: RuntimeExecution; foreign?: boolean },
): SessionDesktops {
  const desktops = desktopsFromRuntimeState(tab.runtimeState)

  return {
    teamId,
    desktops,
    canOpen: (tab.runtimeState?.canOpenDesktop === true || desktops.length > 0) && !tab.foreign,
  }
}
