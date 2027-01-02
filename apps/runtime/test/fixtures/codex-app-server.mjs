#!/usr/bin/env node
// Protocol fixture: no model requests or real credentials.
import { appendFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
// A turn started with this text stays active until it is steered.
const HOLD = 'Fixture held turn'
const DIE = 'Fixture dies'
let held = false

appendFileSync(
  process.env.NUPHOS_SMOKE_RECORD,
  `${JSON.stringify({ method: 'started', params: process.argv.slice(2) })}\n`,
)
// Model requests a 'Fixture usage <n>' turn makes, <n> at a time, and the running total.
const REQUESTS = [
  { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 100, reasoningOutputTokens: 40 },
  { inputTokens: 2000, cachedInputTokens: 1900, outputTokens: 300, reasoningOutputTokens: 100 },
  { inputTokens: 450, cachedInputTokens: 400, outputTokens: 50, reasoningOutputTokens: 0 },
].map((request) => ({ ...request, totalTokens: request.inputTokens + request.outputTokens }))
const total = {
  totalTokens: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
}

for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line)

  if (msg.id === undefined) continue
  appendFileSync(process.env.NUPHOS_SMOKE_RECORD, `${JSON.stringify(msg)}\n`)
  let result = {}
  const model = {
    id: 'smoke-model',
    model: 'smoke-model',
    displayName: 'Smoke',
    description: 'Fixture',
    isDefault: true,
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [
      { reasoningEffort: 'medium', description: 'Medium' },
      { reasoningEffort: 'high', description: 'High' },
    ],
    additionalSpeedTiers: ['fast'],
    inputModalities: ['text'],
  }

  if (msg.method === 'account/read')
    result = { requiresOpenaiAuth: false, account: { type: 'apiKey' } }
  if (msg.method === 'config/read') {
    const config = { model_provider: 'openai' }
    const layers = []

    // A project file that defines a Nuphos server name.
    if (msg.params.cwd?.endsWith('/configured')) {
      config.mcp_servers = { 'nuphos-tools': { enabled: false } }
      layers.push({ name: { type: 'project', dotCodexFolder: '/configured/.codex' }, config })
    }
    // The account's own file defines one.
    if (existsSync(join(dirname(process.env.NUPHOS_SMOKE_RECORD), 'account-configured')))
      layers.push({
        name: { type: 'user', file: '/account/config.toml' },
        config: { mcp_servers: { 'nuphos-tools': { enabled: false } } },
      })
    result = { config, layers }
  }
  if (msg.method === 'model/list')
    result = {
      data: [
        model,
        {
          ...model,
          id: 'smoke-second',
          model: 'smoke-second',
          displayName: 'Second',
          isDefault: false,
          additionalSpeedTiers: [],
        },
        {
          ...model,
          id: 'gpt-6-astra',
          model: 'gpt-6-astra',
          displayName: 'GPT-6-Astra',
          isDefault: false,
          supportedReasoningEfforts: [{ reasoningEffort: 'ultra', description: 'Ultra' }],
          defaultReasoningEffort: 'ultra',
          serviceTiers: [
            { id: 'priority', name: 'Fast', description: 'Faster' },
            { id: 'ultrafast', name: 'Ultrafast', description: 'Fastest' },
          ],
        },
      ],
      nextCursor: null,
    }
  if (msg.method === 'skills/list')
    result = { data: [{ cwd: '/workspace/conv-smoke', skills: [], errors: [] }] }
  if (msg.method === 'thread/start' || msg.method === 'thread/resume')
    result = {
      thread: {
        id: 'smoke-thread',
        turns:
          msg.method === 'thread/resume'
            ? [
                {
                  id: 'history-turn',
                  status: 'completed',
                  items: [
                    {
                      type: 'userMessage',
                      id: 'history-user',
                      content: [
                        { type: 'text', text: 'Earlier question' },
                        { type: 'image', url: 'data:image/png;base64,aGVsbG8=' },
                      ],
                    },
                    { type: 'agentMessage', id: 'history-agent', text: 'Earlier answer' },
                    { type: 'webSearch', id: 'history-search', query: 'Earlier search' },
                  ],
                },
              ]
            : [],
      },
      model: 'smoke-model',
      reasoningEffort: 'medium',
      modelProvider: 'openai',
    }
  if (msg.method === 'thread/read') result = { thread: { id: 'smoke-thread', turns: [] } }
  if (msg.method === 'mcpServerStatus/list') result = { data: [], nextCursor: null }
  if (msg.method === 'thread/goal/get') result = { goal: null }
  if (msg.method === 'turn/start')
    result = { turn: { id: 'smoke-turn', status: 'inProgress', items: [], error: null } }
  if (msg.method === 'turn/steer') {
    // Mirrors App Server: steering never starts a turn and is fenced to the active one.
    if (!held || msg.params.expectedTurnId !== 'smoke-turn') {
      send({ id: msg.id, error: { code: -32600, message: 'no active turn to steer' } })
      continue
    }
    result = { turnId: 'smoke-turn' }
  }
  send({ id: msg.id, result })
  // App Server dies mid-turn, as when the system kills it.
  if (msg.method === 'turn/start' && msg.params.input.some((item) => item.text === DIE))
    process.kill(process.pid, 'SIGKILL')
  if (msg.method === 'turn/start' && msg.params.input.some((item) => item.text === HOLD)) {
    held = true
    continue
  }
  // App Server broadcasts thread-less warnings, such as a failed log write.
  if (
    msg.method === 'turn/start' &&
    msg.params.input.some((item) => item.text === 'Fixture prompt')
  )
    for (const message of [
      "Codex couldn't save diagnostic logs to its local database. Run `codex doctor` for diagnostics.",
      'Falling back from WebSockets to HTTPS transport. request timed out',
      'Fixture warning',
    ])
      send({ method: 'warning', params: { threadId: null, message } })
  // The model stream drops during a search; Codex silently asks again and
  // searches anew.
  if (
    msg.method === 'turn/start' &&
    msg.params.input.some((item) => item.text === 'Fixture dropped search')
  ) {
    const turn = { threadId: 'smoke-thread', turnId: 'smoke-turn' }
    const search = (method, id) =>
      send({ method, params: { ...turn, item: { type: 'webSearch', id, query: '' } } })

    search('item/started', 'dropped-search')
    search('item/started', 'retried-search')
    search('item/completed', 'retried-search')
  }
  const usage =
    msg.method === 'turn/start' && /^Fixture usage (\d)$/.exec(msg.params.input[0]?.text)

  for (const last of usage ? REQUESTS.splice(0, Number(usage[1])) : []) {
    for (const key of Object.keys(total)) total[key] += last[key]
    send({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'smoke-thread',
        turnId: 'smoke-turn',
        tokenUsage: { total: { ...total }, last, modelContextWindow: 200_000 },
      },
    })
  }
  if (msg.method === 'turn/start' || msg.method === 'turn/steer')
    setTimeout(() => {
      held = false
      send({
        method: 'turn/completed',
        params: {
          threadId: 'smoke-thread',
          turn: { id: 'smoke-turn', status: 'completed', items: [], error: null },
        },
      })
    }, 20)
}
