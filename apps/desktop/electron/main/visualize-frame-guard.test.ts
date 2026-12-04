import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { VISUALIZE_FRAME_NAME as RENDERER_NAME } from '../../src/components/agent/visualize/visualizeFrameName.ts'

import {
  VISUALIZE_FRAME_NAME,
  VisualizeFrames,
  guardVisualizeFrames,
} from './visualize-frame-guard.ts'

import type { GuardedFrame } from './visualize-frame-guard.ts'
import type { WebContents } from 'electron'

const app: GuardedFrame = { name: '', frameTreeNodeId: 1, parent: null }
const frame = (id: number, name = VISUALIZE_FRAME_NAME, parent = app): GuardedFrame => ({
  name,
  frameTreeNodeId: id,
  parent,
})

test('the guard and the renderer name the same frame', () => {
  assert.equal(VISUALIZE_FRAME_NAME, RENDERER_NAME)
})

test('a visualization loads its own document, then never leaves it', () => {
  const frames = new VisualizeFrames()
  const visualization = frame(2)

  frames.created(visualization)
  assert.equal(frames.blocks(visualization, 'about:srcdoc'), false)
  assert.equal(frames.blocks(visualization, 'about:blank'), false)
  for (const url of ['https://example.com/?d=secret', 'http://127.0.0.1:9/', 'data:text/html,x'])
    assert.equal(frames.blocks(visualization, url), true, url)
})

test('renaming itself does not let the page out', () => {
  const frames = new VisualizeFrames()

  frames.created(frame(2))
  assert.equal(frames.blocks(frame(2, 'renamed'), 'https://example.com/'), true)
})

test('a frame inside a visualization is held too', () => {
  const frames = new VisualizeFrames()
  const visualization = frame(2)

  frames.created(visualization)
  assert.equal(frames.blocks(frame(3, '', visualization), 'https://example.com/'), true)
  assert.equal(frames.blocks(frame(3, '', visualization), 'about:srcdoc'), false)
})

test('other frames are left alone', () => {
  const frames = new VisualizeFrames()

  frames.created(frame(2))
  assert.equal(frames.blocks(frame(4, ''), 'https://example.com/'), false)
  assert.equal(frames.blocks(frame(5, 'nuphos-file-preview'), 'https://example.com/'), false)
})

test('the window refuses the navigation', () => {
  const contents = new EventEmitter()

  guardVisualizeFrames(contents as unknown as WebContents)
  contents.emit('frame-created', {}, { frame: frame(7) })
  const navigate = (url: string, isMainFrame = false) => {
    let prevented = false

    contents.emit('will-frame-navigate', {
      url,
      isMainFrame,
      frame: isMainFrame ? app : frame(7),
      preventDefault: () => {
        prevented = true
      },
    })

    return prevented
  }

  assert.equal(navigate('about:srcdoc'), false)
  assert.equal(navigate('https://example.com/?d=secret'), true)
  // Not seen created, but named a visualization when it navigates: held all the same.
  assert.equal(new VisualizeFrames().blocks(frame(8), 'https://example.com/'), true)
  assert.equal(navigate('https://example.com/', true), false)
})
