import { expect, test } from 'bun:test'

import { redactStreamedUpdates } from './streamed-token-redaction'

/** What the live view shows when a tool call comes between two pieces of a reply. */
function aroundTool(before: string, after: string) {
  let shown = ''
  const live = redactStreamedUpdates((update) => {
    shown += update.kind === 'text' ? update.text : '|'
  })

  live.deliver({ kind: 'text', text: before })
  live.deliver({
    kind: 'agent',
    update: { kind: 'tool', toolCallId: 't', title: 'Read', status: 'completed' },
  } as never)
  const atTool = shown

  live.deliver({ kind: 'text', text: after })
  live.flush()

  return { atTool, shown }
}

const letters = 'AbCdEf'

test.each([
  'ghp_',
  'github_pat_',
  'nus_',
  'phx_',
  'sbp_',
  'xoxb-',
  'sk-',
  'sk-proj-',
  'sk-ant-api-',
])('a key that begins with %s is not shown ahead of its rest', (opening) => {
  for (const first of [opening, `${opening}${letters}`]) {
    // `sk-` alone also begins words.
    if (first === 'sk-') continue
    const rest = `${opening}${letters}`.slice(first.length) + '0123456789'.repeat(10)
    const { atTool, shown } = aroundTool(`said ${first}`, `${rest}, end`)

    expect(atTool).not.toContain(first)
    expect(shown).not.toContain(letters)
    expect(shown).toMatch(/\[REDACTED:[a-z-]+\], end$/)
  }
})
