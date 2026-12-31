import assert from 'node:assert/strict'
import test from 'node:test'

import { detectSpeechLanguage, pickVoice } from './speechLanguage.ts'

import type { VoiceLike } from './speechLanguage.ts'

test('kana makes a reply Japanese even when it is mostly kanji', () => {
  assert.equal(detectSpeechLanguage('東京都渋谷区の天気は晴れです', 'en'), 'ja')
  assert.equal(detectSpeechLanguage('Kubernetes の Pod を再起動しました', 'zh-TW'), 'ja')
})

test('Chinese follows the interface script', () => {
  assert.equal(detectSpeechLanguage('叢集目前有 12 個 Pod 正在執行', 'zh-TW'), 'zh-TW')
  assert.equal(detectSpeechLanguage('集群目前有 12 个 Pod 正在运行', 'zh-CN'), 'zh-CN')
  assert.equal(detectSpeechLanguage('叢集目前正常', 'en'), 'zh-TW')
})

test('mixed text goes to the script with more letters', () => {
  assert.equal(
    detectSpeechLanguage('Restarted the deployment and checked the logs 已完成', 'zh-TW'),
    'en',
  )
  assert.equal(detectSpeechLanguage('已重新啟動 deployment，也檢查過日誌與事件紀錄', 'en'), 'zh-TW')
})

test('Korean and Thai are recognised, anything else is English', () => {
  assert.equal(detectSpeechLanguage('배포를 다시 시작했습니다', 'en'), 'ko')
  assert.equal(detectSpeechLanguage('รีสตาร์ทเรียบร้อยแล้ว', 'en'), 'th')
  assert.equal(detectSpeechLanguage('Listo, reinicié el despliegue.', 'es'), 'en')
  assert.equal(detectSpeechLanguage('', 'ja'), 'en')
})

const voice = (lang: string, name: string, localService = true, isDefault = false): VoiceLike => ({
  lang,
  name,
  localService,
  default: isDefault,
})

test('Traditional Chinese falls back to Hong Kong, then Simplified', () => {
  const tw = voice('zh-TW', 'Meijia')
  const hk = voice('zh-HK', 'Sinji')
  const cn = voice('zh-CN', 'Tingting')

  assert.equal(pickVoice([cn, hk, tw], 'zh-TW'), tw)
  assert.equal(pickVoice([cn, hk], 'zh-TW'), hk)
  assert.equal(pickVoice([cn], 'zh-TW'), cn)
  assert.equal(pickVoice([tw, cn], 'zh-CN'), cn)
})

test('network voices are never picked; among on-device ones the default wins', () => {
  const network = voice('en-US', 'Google US English', false, true)
  const local = voice('en-US', 'Samantha')
  const localDefault = voice('en-US', 'Alex', true, true)

  assert.equal(pickVoice([network], 'en'), null)
  assert.equal(pickVoice([network, local], 'en'), local)
  assert.equal(pickVoice([network, local, localDefault], 'en'), localDefault)
  // A network zh-TW voice does not stop the fall back to an on-device zh-CN one.
  assert.equal(
    pickVoice([voice('zh-TW', 'Google 國語', false), voice('zh-CN', 'Tingting')], 'zh-TW')?.name,
    'Tingting',
  )
})

test('on macOS, a regular voice wins over novelty and Eloquence ones', () => {
  // As this Mac lists them: alphabetical, all on-device, none the default.
  const en = ['Albert', 'Bad News', 'Eddy (English (United States))', 'Fred', 'Kathy', 'Samantha']
  const ja = ['Eddy (Japanese (Japan))', 'Flo (Japanese (Japan))', 'Kyoko']

  assert.equal(
    pickVoice(
      en.map((name) => voice('en-US', name)),
      'en',
    )?.name,
    'Samantha',
  )
  assert.equal(
    pickVoice(
      ja.map((name) => voice('ja-JP', name)),
      'ja',
    )?.name,
    'Kyoko',
  )
  assert.equal(pickVoice([voice('en-US', 'Albert'), voice('en-US', 'Fred')], 'en')?.name, 'Fred')
  assert.equal(pickVoice([voice('en-US', 'Albert')], 'en')?.name, 'Albert')
})

test('underscored and bare language tags match', () => {
  const ja = voice('ja_JP', 'Kyoko')

  assert.equal(pickVoice([ja], 'ja'), ja)
  assert.equal(pickVoice([voice('en', 'Generic')], 'en')?.name, 'Generic')
})

test('no voice for the language gives null, never another language', () => {
  assert.equal(pickVoice([voice('en-US', 'Samantha')], 'ja'), null)
  assert.equal(pickVoice([], 'en'), null)
})
