import { randomUUID } from 'node:crypto'

// E2E_SHELL_KEY: a shell still running, with a fake key on its command line and in its output.
export const SHELL_KEY = `ghp_${'e2eFakeShel0'.repeat(3)}`

export function shellKey({ send, sessionId }) {
  const command = `watch-deploy --token ${SHELL_KEY}`

  send({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: randomUUID(),
        title: command,
        kind: 'execute',
        status: 'in_progress',
        content: [{ type: 'terminal', terminalId: 'e2e-shell' }],
        _meta: { terminal_output: `signed in with\n${SHELL_KEY}\nwatching` },
      },
    },
  })
}
