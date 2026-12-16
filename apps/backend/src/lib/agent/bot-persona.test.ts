import { expect, test } from 'bun:test'

import {
  BOT_PERSONA_HEADING,
  BOT_PERSONA_VOICES,
  BOT_PERSONAS,
  botPersonaInstructions,
  botPersonaOf,
  botPersonaState,
  carryBotPersona,
  rewriteBotPersona,
} from './bot-persona'

const starter = 'Starter rules.\n\n- Keep notes short.\n\nMorning brief: 08:00.'

test('the default personality carries the voice but none of the template setup', () => {
  const text = botPersonaInstructions()

  expect(text.startsWith(BOT_PERSONA_HEADING)).toBe(true)
  expect(text).toContain('Your voice')
  expect(text).toContain('How you text')
  expect(text).not.toContain('Getting set up')
  expect(text).not.toContain('Morning brief')
  expect(botPersonaInstructions()).toBe(botPersonaInstructions('cheeky'))
})
test('the gentle personality is plain and kind, with none of the banter', () => {
  const text = botPersonaInstructions('gentle')

  expect(text).toContain('Your voice (plain, kind and clear)')
  expect(text).toContain('never tease')
  expect(text).not.toContain('Take the bait')
})
test('there are five distinct voices, each of which can be switched away from', () => {
  expect(BOT_PERSONAS).toEqual(['gentle', 'professional', 'concise', 'coach', 'cheeky'])
  expect(new Set(Object.values(BOT_PERSONA_VOICES)).size).toBe(BOT_PERSONAS.length)

  for (const persona of BOT_PERSONAS) {
    const voice = BOT_PERSONA_VOICES[persona]

    expect(voice).toContain('Your voice (')
    expect(voice).toContain('Sincerely asked, say plainly you are an AI')
    expect(voice).toContain('switch at once and save it')
    expect(voice.length).toBeLessThan(3500)
  }
})
test("a Bot's voice is read back from its instructions, and only when it has one of ours", () => {
  for (const persona of BOT_PERSONAS)
    expect(botPersonaOf(`Starter\n\n${botPersonaInstructions(persona)}`)).toBe(persona)
  expect(botPersonaOf('Your own words, no section')).toBeNull()
  expect(botPersonaOf(undefined)).toBeNull()
})
test('the state tells a known voice from a hand-edited section and from no section', () => {
  expect(botPersonaState(`${starter}\n\n${botPersonaInstructions('coach')}`)).toBe('coach')
  expect(botPersonaState(`${starter}\n\n${BOT_PERSONA_HEADING}:\nTalk like a pirate.`)).toBe(
    'custom',
  )
  expect(botPersonaState(starter)).toBeNull()
  expect(botPersonaState('')).toBeNull()
  expect(botPersonaState(undefined)).toBeNull()
})
test('switching replaces the voice in place and leaves everything else as it was', () => {
  const before = `${starter}\n\n${botPersonaInstructions('cheeky')}\n\nPS: always sign off with the date.`
  const after = rewriteBotPersona(before, 'professional')

  expect(after).toBe(
    `${starter}\n\n${BOT_PERSONA_HEADING}:\n${BOT_PERSONA_VOICES.professional}\n\nPS: always sign off with the date.`,
  )
  expect(botPersonaOf(after)).toBe('professional')
  expect(after).not.toContain(BOT_PERSONA_VOICES.cheeky)
})
test('switching every voice to every other round-trips without residue', () => {
  const base = `${starter}\n\n${botPersonaInstructions('gentle')}`

  for (const from of BOT_PERSONAS)
    for (const to of BOT_PERSONAS) {
      const start = rewriteBotPersona(base, from)
      const end = rewriteBotPersona(start, to)

      expect(end).toBe(`${starter}\n\n${botPersonaInstructions(to)}`)
    }
})
test('a hand-edited section is replaced from its heading to the end, the rest kept', () => {
  const edited = `${starter}\n\n${BOT_PERSONA_HEADING}:\nTalk like a pirate.\nArr.`

  expect(rewriteBotPersona(edited, 'concise')).toBe(
    `${starter}\n\n${botPersonaInstructions('concise')}`,
  )
})
test('instructions without a section get one appended, an empty Bot gets just the section', () => {
  expect(rewriteBotPersona(`${starter}\n`, 'coach')).toBe(
    `${starter}\n\n${botPersonaInstructions('coach')}`,
  )
  expect(rewriteBotPersona('', 'gentle')).toBe(botPersonaInstructions('gentle'))
})
test("a voice's text is inserted literally, whatever characters it holds", () => {
  const before = `${starter}\n\n${botPersonaInstructions('gentle')}`

  expect(rewriteBotPersona(before, 'cheeky')).toContain('「你會幹嘛」')
  expect(rewriteBotPersona(before, 'cheeky')).toBe(
    `${starter}\n\n${botPersonaInstructions('cheeky')}`,
  )
})

const owned = `Be useful.\n\n${botPersonaInstructions('coach')}`

test('a Bot that rewrites its instructions keeps the personality its owner picked', () => {
  const next = carryBotPersona(owned, 'You are tt.\n\nResponsibilities: inbox.')

  expect(botPersonaOf(next)).toBe('coach')
  expect(next.startsWith('You are tt.\n\nResponsibilities: inbox.\n\n')).toBe(true)
})

test('a hand-edited section is carried over as it is', () => {
  const custom = `Be useful.\n\n${BOT_PERSONA_HEADING}:\nMy own voice.`

  expect(carryBotPersona(custom, 'New.')).toBe(`New.\n\n${BOT_PERSONA_HEADING}:\nMy own voice.`)
})

test('instructions with their own section, a clear, or no earlier section are untouched', () => {
  const own = `New.\n\n${botPersonaInstructions('concise')}`

  expect(carryBotPersona(owned, own)).toBe(own)
  expect(carryBotPersona(owned, '')).toBe('')
  expect(carryBotPersona('Be useful.', 'New.')).toBe('New.')
  expect(carryBotPersona(undefined, 'New.')).toBe('New.')
})
