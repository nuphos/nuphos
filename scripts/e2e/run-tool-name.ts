// With Full Access off, whether a call needs an approval card is decided by the tool's real name,
// not by a title that reads like a Nuphos host tool, on a real backend and OpenAB runtime.
import { randomUUID } from 'node:crypto'

import { client, must } from './binding-access-scenarios.ts'
import { artifacts, stopAll } from './processes.ts'
import { startStack } from './stack.ts'

const ASKED = '"type":"tool-approval-request"'
const ALLOWED = '"decision":"allow"'
let failed = false

const check = (label: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} (${detail})`)
  if (!ok) failed = true
}

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()
  const as = client(stack.apiUrl, stack.token)

  const chat = (id: string, text: string) => ({
    id,
    teamId: stack.teamId,
    messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
  })

  /** Sends the prompt and reads the live stream until the call is asked about or allowed. */
  const outcomeOf = async (call: string): Promise<string> => {
    const id = randomUUID()
    const hello = `Hello E2E_DELIVERY:tool-name-hello-${call}`

    // The chat exists once it has had a turn; only then can Full Access be turned off.
    must((await as('POST', '/agent/chat', chat(id, hello))).status === 200, 'the first turn to run')
    const off = await as('PUT', '/agent/auto-mode/bypass', { sessionId: id, bypass: false })

    must(off.status === 200, `Full Access to turn off, got ${off.status}`)
    const stop = new AbortController()
    const text = `Run it E2E_PERMISSION_NAMED:${call} E2E_DELIVERY:tool-name-${call}`
    const response = await fetch(`${stack.apiUrl}/agent/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(chat(id, text)),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(60_000)]),
    })

    must(response.ok && response.body !== null, `chat to start, got ${response.status}`)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let stream = ''

    while (!stream.includes(ASKED) && !stream.includes(ALLOWED)) {
      const { done, value } = await reader.read()

      if (done) break
      stream += decoder.decode(value, { stream: true })
    }
    stop.abort()
    if (stream.includes(ASKED)) return 'card shown'

    return stream.includes(ALLOWED) ? 'ran without a card' : 'neither'
  }

  const expected = {
    shell: ['a shell command titled like a host tool', 'card shown'],
    agent: ['a sub-agent titled like a host tool', 'card shown'],
    nameless: ['a call without a tool name, titled like a host tool', 'card shown'],
    otherServer: ["another server's tool from Antigravity", 'card shown'],
    codebuddyShell: ["CodeBuddy's shell command titled like a host tool", 'card shown'],
    codebuddyOther: ["another server's deferred tool from CodeBuddy", 'card shown'],
    codebuddyShared: ['a CodeBuddy name two servers can share', 'card shown'],
    claude: ['a real host tool from Claude Code', 'ran without a card'],
    unannounced: ['a real host tool named only by its request', 'ran without a card'],
    codex: ['a real host tool from Codex', 'ran without a card'],
    antigravity: ['a real host tool from Antigravity', 'ran without a card'],
    codebuddy: ['a real deferred host tool from CodeBuddy', 'ran without a card'],
    codebuddyUnannounced: ["CodeBuddy's host tool named only by its request", 'ran without a card'],
  } as const

  for (const [call, [label, wanted]] of Object.entries(expected)) {
    const got = await outcomeOf(call)

    check(`${label}: ${wanted}`, got === wanted, got)
  }
} catch (error) {
  console.error(error)
  failed = true
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
