import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { ARTIFACT_FRAME_NAME as RENDERER_ARTIFACT_NAME } from '../../src/components/agent/artifacts/artifactFrameName.ts'
import { VISUALIZE_FRAME_NAME as RENDERER_VISUALIZE_NAME } from '../../src/components/agent/visualize/visualizeFrameName.ts'

import {
  ARTIFACT_FRAME_NAME,
  SrcdocFrames,
  VISUALIZE_FRAME_NAME,
  guardSrcdocFrames,
} from './srcdoc-frame-guard.ts'

import type { GuardedFrame } from './srcdoc-frame-guard.ts'
import type { WebContents } from 'electron'

const app: GuardedFrame = { name: '', frameTreeNodeId: 1, parent: null }
const frame = (id: number, name = VISUALIZE_FRAME_NAME, parent = app): GuardedFrame => ({
  name,
  frameTreeNodeId: id,
  parent,
})

test('the guard and the renderer name the same frames', () => {
  assert.equal(VISUALIZE_FRAME_NAME, RENDERER_VISUALIZE_NAME)
  assert.equal(ARTIFACT_FRAME_NAME, RENDERER_ARTIFACT_NAME)
  assert.notEqual(ARTIFACT_FRAME_NAME, VISUALIZE_FRAME_NAME)
})

test('an artifact or a visualization loads its own document, then never leaves it', () => {
  for (const name of [VISUALIZE_FRAME_NAME, ARTIFACT_FRAME_NAME]) {
    const frames = new SrcdocFrames()
    const held = frame(2, name)

    frames.created(held)
    assert.equal(frames.blocks(held, 'about:srcdoc'), false, name)
    assert.equal(frames.blocks(held, 'about:blank'), false, name)
    for (const url of ['https://example.com/?d=1', 'http://127.0.0.1:9/', 'data:text/html,x'])
      assert.equal(frames.blocks(held, url), true, `${name} ${url}`)
  }
})

test('renaming itself does not let the page out', () => {
  const frames = new SrcdocFrames()

  frames.created(frame(2))
  frames.created(frame(3, ARTIFACT_FRAME_NAME))
  assert.equal(frames.blocks(frame(2, 'renamed'), 'https://example.com/'), true)
  assert.equal(frames.blocks(frame(3, 'renamed'), 'https://example.com/'), true)
})

test('a frame inside an artifact or a visualization is held too', () => {
  const frames = new SrcdocFrames()
  const visualization = frame(2)
  const artifact = frame(4, ARTIFACT_FRAME_NAME)

  frames.created(visualization)
  frames.created(artifact)
  assert.equal(frames.blocks(frame(3, '', visualization), 'https://example.com/'), true)
  assert.equal(frames.blocks(frame(3, '', visualization), 'about:srcdoc'), false)
  assert.equal(frames.blocks(frame(5, '', artifact), 'https://example.com/'), true)
})

test('other frames are left alone', () => {
  const frames = new SrcdocFrames()

  frames.created(frame(2))
  frames.created(frame(3, ARTIFACT_FRAME_NAME))
  assert.equal(frames.blocks(frame(4, ''), 'https://example.com/'), false)
  assert.equal(frames.blocks(frame(5, 'nuphos-file-preview'), 'https://example.com/'), false)
})

test('the window refuses the navigation', () => {
  const contents = new EventEmitter()

  guardSrcdocFrames(contents as unknown as WebContents)
  contents.emit('frame-created', {}, { frame: frame(7) })
  contents.emit('frame-created', {}, { frame: frame(9, ARTIFACT_FRAME_NAME) })
  const navigate = (url: string, from: GuardedFrame, isMainFrame = false) => {
    let prevented = false

    contents.emit('will-frame-navigate', {
      url,
      isMainFrame,
      frame: isMainFrame ? app : from,
      preventDefault: () => {
        prevented = true
      },
    })

    return prevented
  }

  for (const from of [frame(7), frame(9, 'renamed')]) {
    assert.equal(navigate('about:srcdoc', from), false)
    assert.equal(navigate('https://example.com/?d=1', from), true)
    assert.equal(navigate('https://example.com/', from, true), false)
  }
  // Not seen created, but named one when it navigates: held all the same.
  assert.equal(new SrcdocFrames().blocks(frame(8), 'https://example.com/'), true)
  assert.equal(
    new SrcdocFrames().blocks(frame(8, ARTIFACT_FRAME_NAME), 'https://example.com/'),
    true,
  )
})
