import assert from 'node:assert/strict'
import test from 'node:test'

import { starterGreeting } from './starter-greeting.ts'

const LOCALES = ['en', 'zh-TW', 'zh-CN', 'ja', 'ko', 'th', 'id', 'es', 'fr']
const INVITES: [string, readonly string[]][] = [
  ['no tool', []],
  ['only Linear', ['Linear']],
  ['one other tool', ['Gmail']],
  ['other tools', ['GitHub', 'Notion']],
  ['three tools', ['Gmail', 'Linear', 'Sentry']],
]
// Box, gift and trial credit, in every language the greeting speaks.
const BOX_WORDS =
  /\bBox\b|trial|credit|送你|試用|额度|額度|试用|試用クレジット|お試し|체험|크레딧|ทดลอง|เครดิต|uji coba|kredit|prueba|crédito|essai|crédit\b/i

for (const [invite, tools] of INVITES) {
  test(`a Bot on the free computer keeps the trial wording (${invite})`, () => {
    const text = starterGreeting('en', tools, 'opencode')

    assert.match(text, /^Welcome! This is your first computer from Nuphos/)
    assert.match(text, /This computer is yours to try for now/)
    if (tools.length) assert.match(text, /trial credit/)
    else assert.match(text, /What would you like to try first\?$/)
  })

  for (const [agentRuntime, name] of [
    ['claude-code', 'Claude Code'],
    ['codex', 'Codex'],
  ]) {
    test(`a Bot on this computer's ${name} never mentions the trial (${invite})`, () => {
      for (const locale of LOCALES) {
        const text = starterGreeting(locale, tools, agentRuntime)

        assert.doesNotMatch(text, BOX_WORDS, `${locale}: ${text}`)
        assert.ok(text.includes(name), `${locale} names ${name}`)
        assert.equal(text.split('\n\n').length, 3, `${locale} has three paragraphs`)
        for (const tool of tools) assert.ok(text.includes(tool), `${locale} names ${tool}`)
      }
    })
  }
}

test('the own-computer wording is the agreed English and Traditional Chinese', () => {
  assert.equal(
    starterGreeting('en', ['Linear'], 'codex'),
    [
      'Welcome! I’m your first Bot. I work in Codex on this computer, signed in with your own account, so you can give me a small task and see what a Bot can do.',
      'What I do uses your own Codex plan, just like when you use it yourself. This computer needs to be on and online for me to reply.',
      'You picked Linear. Click Connect Linear below, and we can try a small task together.',
    ].join('\n\n'),
  )
  assert.equal(
    starterGreeting('zh-TW', ['GitHub', 'Notion'], 'claude-code'),
    [
      '歡迎！我是你的第一個 Bot，在這台電腦的 Claude Code 上工作，用的是你自己的帳號。你可以先交給我一件小事，看看 Bot 能怎麼幫你。',
      '我做的事會用到你自己的 Claude Code 方案，跟你平常自己用一樣。這台電腦要開著、連上網路，我才能回覆你。',
      '你剛才選了 GitHub 和 Notion。選下方想連接的工具，我們就能一起跑一個小任務。',
    ].join('\n\n'),
  )
})

test('an unknown locale falls back to English', () => {
  assert.match(starterGreeting('de', [], 'codex'), /^Welcome! I’m your first Bot/)
})

test('a single Google pick is named in every language, not greeted as nothing picked', () => {
  for (const locale of LOCALES) {
    for (const runtime of ['opencode', 'codex']) {
      const text = starterGreeting(locale, ['Gmail'], runtime)
      const none = starterGreeting(locale, [], runtime)

      assert.ok(text.includes('Gmail'), `${locale}/${runtime}: ${text}`)
      assert.notEqual(text, none)
    }
  }
})

test('one pick points at its own Connect button, in every language', () => {
  const buttons: Record<string, string> = {
    en: 'Connect Gmail',
    'zh-TW': '「連接 Gmail」',
    'zh-CN': '“连接 Gmail”',
    ja: '「Gmail を接続」',
    ko: '"Gmail 연결"',
    th: '"เชื่อมต่อ Gmail"',
    id: 'Hubungkan Gmail',
    es: 'Conectar Gmail',
    fr: 'Connecter Gmail',
  }

  for (const locale of LOCALES) {
    for (const runtime of ['opencode', 'claude-code']) {
      const text = starterGreeting(locale, ['Gmail'], runtime)

      assert.ok(text.includes(buttons[locale]), `${locale}/${runtime}: ${text}`)
    }
  }
})

const invitationOn = (locale: string, tools: string[], runtime: string) =>
  starterGreeting(locale, tools, runtime).split('\n\n').at(-1) ?? ''
const invitation = (locale: string, tools: string[]) => invitationOn(locale, tools, 'opencode')

test('several picks are listed as each language reads them', () => {
  assert.match(invitation('en', ['Gmail', 'Linear']) ?? '', /^You picked Gmail and Linear\. /)
  assert.match(
    invitation('en', ['Gmail', 'Linear', 'Sentry']) ?? '',
    /^You picked Gmail, Linear, and Sentry\. /,
  )
  assert.match(
    invitation('zh-TW', ['Gmail', 'Linear', 'Sentry']) ?? '',
    /^你剛才選了 Gmail、Linear 和 Sentry。/,
  )
  assert.match(
    invitation('es', ['Gmail', 'Linear', 'Sentry']) ?? '',
    /^Has elegido Gmail, Linear y Sentry\. /,
  )
  assert.match(invitation('ja', ['Gmail', 'Linear']) ?? '', /^Gmail と Linear を選びましたね。/)
})

test('Linear takes the same single-pick path as every other tool', () => {
  for (const locale of LOCALES) {
    for (const runtime of ['opencode', 'codex']) {
      const linear = invitationOn(locale, ['Linear'], runtime)
      const github = invitationOn(locale, ['GitHub'], runtime)

      assert.equal(linear, github.replaceAll('GitHub', 'Linear'), `${locale}/${runtime}`)
    }
  }
})

test('a Google pick says it signs in with the member’s own Google account', () => {
  assert.equal(
    invitation('en', ['Gmail']),
    'You picked Gmail. Click Connect Gmail below to try a small task with your trial credit. Google tools sign in with your own Google account.',
  )
  assert.equal(
    invitation('zh-TW', ['Google Calendar', 'Linear']),
    '你剛才選了 Google Calendar 和 Linear。選下方想連接的工具，就能用試用額度跑一個小任務。Google 的工具會用你自己的 Google 帳號登入。',
  )
  for (const locale of LOCALES) {
    for (const runtime of ['opencode', 'claude-code']) {
      assert.match(
        invitationOn(locale, ['Gmail'], runtime),
        /Google .*Google/,
        `${locale}/${runtime}`,
      )
      assert.doesNotMatch(invitationOn(locale, ['GitHub', 'Linear'], runtime), /Google/, locale)
    }
  }
})
