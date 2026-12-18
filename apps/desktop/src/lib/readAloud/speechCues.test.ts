import assert from 'node:assert/strict'
import test from 'node:test'

import { cuesFor, prepareSpeech } from './speechCues.ts'

const REPLY_EN = [
  'Restarted the deployment and checked the logs.',
  '',
  '```sh',
  'kubectl rollout restart deploy/api',
  '```',
  '',
  'See https://example.com/runbook for details.',
].join('\n')

const REPLY_ZH = [
  '已重新啟動部署，也檢查過日誌與事件紀錄。',
  '',
  '```sh',
  'kubectl rollout restart deploy/api',
  '```',
  '',
  '詳情請看 https://example.com/runbook 這份文件。',
].join('\n')

test('an English reply gets English cues under a Chinese interface', () => {
  const speech = prepareSpeech(REPLY_EN, 'zh-TW')

  assert.equal(speech.language, 'en')
  const spoken = speech.chunks.join(' ')

  assert.ok(spoken.includes(cuesFor('en').codeBlock), spoken)
  assert.ok(spoken.includes(` ${cuesFor('en').link} `), spoken)
  assert.ok(!/\p{Script=Han}/u.test(spoken), spoken)
})

test('a Chinese reply gets Chinese cues under an English interface', () => {
  const speech = prepareSpeech(REPLY_ZH, 'en')

  assert.equal(speech.language, 'zh-TW')
  const spoken = speech.chunks.join(' ')

  assert.ok(spoken.includes(cuesFor('zh-TW').codeBlock), spoken)
  assert.ok(spoken.includes(cuesFor('zh-TW').link), spoken)
  assert.ok(!spoken.includes(cuesFor('en').codeBlock), spoken)
})

test('Simplified cues follow a zh-CN interface, Japanese cues a Japanese reply', () => {
  assert.equal(prepareSpeech(REPLY_ZH, 'zh-CN').chunks.join(' ').includes('此处省略代码。'), true)
  const ja = prepareSpeech('ログを確認しました。\n\n| a | b |\n|---|---|\n| 1 | 2 |', 'en')

  assert.equal(ja.language, 'ja')
  assert.ok(ja.chunks.join(' ').includes(cuesFor('ja').table))
})

test('cue words do not sway the language: many links in a Chinese reply', () => {
  const links = Array.from({ length: 8 }, (_, i) => `https://example.com/${i}`).join(' ')
  const speech = prepareSpeech(`請看這些頁面 ${links}`, 'en')

  assert.equal(speech.language, 'zh-TW')
})

test('the long-reply cue is in the reply language too', () => {
  const long = '這是一段很長的回覆內容。'.repeat(600)
  const speech = prepareSpeech(long, 'en')

  assert.equal(speech.truncated, true)
  assert.equal(speech.chunks.at(-1), cuesFor('zh-TW').truncated)
})
