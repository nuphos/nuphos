import { promises as fs } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'bun:test'

import { isValidCronExpression, nextCronRun } from '@/lib/cron'

import { getBuiltinSkillsDirectory } from '../skill-store/inject'
import { validateCreateTriggerShape } from '../trigger-service/create-validation'

describe('triggers skill: one-time alarm recipe', () => {
  test('the alarm example is a valid cron Trigger that fires exactly once before it expires', async () => {
    const skill = await fs.readFile(
      path.join(getBuiltinSkillsDirectory(), 'triggers', 'SKILL.md'),
      'utf8',
    )
    const section = skill.slice(skill.indexOf('## One-time alarm'))
    const json = /```json\n([\s\S]*?)```/.exec(section)?.[1]

    expect(json).toBeDefined()
    const alarm = JSON.parse(json ?? '{}') as {
      triggerType: 'cron'
      cronExpression: string
      expiresAt: string
    }
    const expiresAt = new Date(alarm.expiresAt)

    expect(() => {
      validateCreateTriggerShape({
        triggerType: alarm.triggerType,
        cronExpression: alarm.cronExpression,
        expiresAt,
        name: 'x',
        messageTemplate: 'x',
        targetSessionId: 'x',
      })
    }).not.toThrow()
    expect(isValidCronExpression(alarm.cronExpression)).toBe(true)

    // It rings within the minutes before expiresAt, and its next run is after it.
    const ring = nextCronRun(alarm.cronExpression, new Date(expiresAt.getTime() - 15 * 60_000))

    expect(ring.getTime()).toBeLessThan(expiresAt.getTime())
    expect(nextCronRun(alarm.cronExpression, ring).getTime()).toBeGreaterThan(expiresAt.getTime())
  })
})
