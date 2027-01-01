import { z } from 'zod'

import { isEnvelope } from '@/lib/identity/encryption'
import { plaintextRefused } from '@/lib/team-encryption'

import { sealedCallField, withLabel } from './labeling'
import { createLocalExecTool } from './local-tools'

import type {
  LocalExecDevice,
  LocalExecInput,
  LocalExecTurn,
  LocalExecToolResult,
} from './local-tools'

/** write always submits: any trailing line ending, real or escaped, becomes exactly one Enter. */
const lineEnding = /(?:[\r\n]|\\[rn])$/

function submitted(data: string): string {
  let input = data

  while (lineEnding.test(input)) input = input.replace(lineEnding, '')

  return `${input}\r`
}

/** Shares local_exec's device selection, ownership, membership and audit boundary. */
export function createLocalTerminalTool(devices: LocalExecDevice[], turn: LocalExecTurn): unknown {
  const exec = createLocalExecTool(devices, turn, 'terminal') as {
    execute: (input: LocalExecInput & { label: string }) => Promise<LocalExecToolResult>
  }

  return withLabel(
    {
      description:
        'Open and operate a shared local terminal in the Desktop conversation dock. ' +
        'The user and agent can both send input to the same shell; human input does not disable agent input. The selected Desktop must be online; the conversation can be in the background. ' +
        'Use action=open, then the returned terminalId for read, write or interrupt. ' +
        "action=list returns the terminals already in this conversation's dock, including ones the user opened; list first when the user refers to their terminal. " +
        'write types data and presses Enter once, so send the command alone. read returns bounded recent output, not proof a command completed. ' +
        'The shell persists between calls until the tab closes. Output may contain ANSI codes. ' +
        'Terminals in other conversations are not accessible. ' +
        'A request to open a terminal and run a command belongs here: NEVER emulate it by using local_exec to launch or drive an external terminal app. Follow the same local command authorization rules.',
      execute: async (input: {
        action: string
        terminalId?: string
        data?: string
        cwd?: string
        device?: string
        call?: string
      }) => {
        const { device, call, ...request } = input
        const unsealed = await plaintextRefused(
          turn.teamId,
          request.data || undefined,
          request.cwd,
          call,
        )

        if (unsealed) return { error: unsealed }
        if (request.data !== undefined) request.data = submitted(request.data)
        const result = await exec.execute({
          label: 'Desktop terminal',
          device,
          call,
          command: JSON.stringify({ ...request, teamId: turn.teamId, sessionId: turn.sessionId }),
        })

        if ('error' in result) return result
        if (result.exitCode !== 0) return { error: result.stderr }

        return isEnvelope(result.stdout)
          ? { result: result.stdout }
          : (JSON.parse(result.stdout) as unknown)
      },
    },
    {
      action: z.enum(['list', 'open', 'read', 'write', 'interrupt']),
      terminalId: z.string().min(1).max(200).optional(),
      // 65536 and 4096 characters of any script, sealed.
      data: z.string().max(265_000).optional(),
      cwd: z.string().min(1).max(17_000).optional(),
      device: z.string().optional(),
      call: sealedCallField,
    },
  )
}
