import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Streamdown } from 'streamdown'

import { messageCjkPlugin, messageRemarkPlugins } from './messageRemarkPlugins.ts'

// The same remark and CJK plugins as MessageResponse.
const render = (markdown: string) =>
  renderToStaticMarkup(
    createElement(Streamdown, {
      mode: 'static',
      plugins: { cjk: messageCjkPlugin },
      remarkPlugins: messageRemarkPlugins,
      children: markdown,
    }),
  )

test('a single tilde stays as written, a double tilde strikes through', () => {
  for (const markdown of [
    'Cleaned ~/notes and kept~/notes/archive as asked.',
    'Disk use went from ~3 GB to~1 GB.',
    '已清理 ~/notes（共 3 項）。最大一項：~/notes/archive',
    '保留~/notes/bin 與~/notes/old',
  ]) {
    assert.doesNotMatch(render(markdown), /<del/, markdown)
    assert.equal(render(markdown).split('~').length, markdown.split('~').length, markdown)
  }

  assert.match(render('The old plan is ~~cancelled~~.'), /<del[^>]*>cancelled<\/del>/)
  assert.match(render('計畫已~~取消~~。'), /<del[^>]*>取消<\/del>/)
  assert.match(
    render('Kept ~/notes, the plan is ~~cancelled~~.'),
    /~\/notes.*<del[^>]*>cancelled<\/del>/s,
  )
})
