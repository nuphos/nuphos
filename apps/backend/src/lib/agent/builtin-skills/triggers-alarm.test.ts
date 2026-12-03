import { promises as fs } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'bun:test'

import { parseDueAt } from '../reminder-time'
import { getBuiltinSkillsDirectory } from '../skill-store/inject'

describe('triggers skill: one-time alarm recipe', () => {
  test('the alarm body is scheduled work with a due time the reminders API accepts', async () => {
    const skill = await fs.readFile(
      path.join(getBuiltinSkillsDirectory(), 'triggers', 'SKILL.md'),
      'utf8',
    )
    const section = skill.slice(skill.indexOf('## One-time alarm'))
    const json = /```json\n([\s\S]*?)```/.exec(section)?.[1]
    const alarm = JSON.parse(json ?? '{}') as { kind?: string; dueAt?: string; text?: string }

    expect(section).toContain('/agent-reminders')
    expect(alarm.kind).toBe('task')
    expect(alarm.text).toBeTruthy()
    expect(parseDueAt(alarm.dueAt ?? '')).toBeInstanceOf(Date)
  })
})
