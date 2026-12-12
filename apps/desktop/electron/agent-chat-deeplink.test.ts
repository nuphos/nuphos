import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseAgentChatUrl } from './agent-chat-deeplink.ts'

test('reads the prompt, files and team of an agent-chat link', () => {
  assert.deepEqual(
    parseAgentChatUrl(
      'nuphos://agent-chat?prompt=%20Look%20&file=/var/log/a.log&files=b.log&file=/var/log/a.log&cwd=/repo&source=codex&team_id=t1',
    ),
    {
      prompt: 'Look',
      files: ['/var/log/a.log', '/repo/b.log'],
      cwd: '/repo',
      source: 'codex',
      teamId: 't1',
    },
  )
})

test('an agent-chat link has no way to send its prompt on its own', () => {
  for (const query of [
    'autoSend=1',
    'autoSend=true',
    'auto_send=1',
    'draft=0',
    'autoSend=1&draft=0',
  ]) {
    const payload = parseAgentChatUrl(`nuphos://agent-chat?prompt=hi&file=/repo/a.txt&${query}`)

    assert.deepEqual(
      payload,
      {
        prompt: 'hi',
        files: ['/repo/a.txt'],
        cwd: undefined,
        source: undefined,
        teamId: undefined,
      },
      query,
    )
  }
})

test('rejects other links and empty ones', () => {
  for (const value of [
    'nuphos://open?path=/',
    'https://agent-chat?prompt=hi',
    'nuphos://agent-chat',
    'nuphos://agent-chat?prompt=%20%20',
    'not a url',
  ])
    assert.equal(parseAgentChatUrl(value), null, value)
})
