// What a viewer does to this computer on Windows (windows-input.ts), and above all when it stops:
// the handover's end is the deadline for every event it sent — the one the driver is still acting
// on is called off, and the ones queued behind it are never sent at all.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { WindowsInput } from './windows-input.ts'

/**
 * A stand-in Cua Driver: it writes down everything it was told and takes its time answering, so a
 * second event is still queued while the first is in flight. It stays up when its host stops it,
 * which is only so the test can read what it was told before it died.
 */
const FAKE_DRIVER = `#!/usr/bin/env node
const fs = require('node:fs')
const log = __filename + '.log'

fs.writeFileSync(__filename + '.pid', String(process.pid))
process.on('SIGTERM', () => {})
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  const send = (result) =>
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n')

  if (message.method === 'initialize') send({})
  if (message.method === 'notifications/cancelled') fs.appendFileSync(log, 'cancelled\\n')
  if (message.method === 'tools/call') {
    const { name, arguments: args } = message.params
    fs.appendFileSync(log, (name === 'move_cursor' ? name + ' ' + args.x : name) + '\\n')
    setTimeout(() => send({ content: [] }), 400)
  }
})
`

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('the viewer leaving calls off the event in flight and sends none of the rest', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cua-driver-'))
  const driver = path.join(dir, 'cua-driver.exe')

  writeFileSync(driver, FAKE_DRIVER, { mode: 0o755 })
  const input = new WindowsInput(driver)
  const told = () => readFileSync(`${driver}.log`, 'utf8').trim().split('\n')

  try {
    // Return goes first and the driver is busy with it; tab is still waiting its turn.
    input.key(true, 0xff0d)
    input.key(true, 0xff09)
    // Not a fixed wait: a driver slow to start would be stopped before it heard anything.
    for (let i = 0; i < 500 && !existsSync(`${driver}.log`); i++) await wait(10)
    input.close()
    // Longer than the driver takes to answer the first event, so the queue would have moved on.
    await wait(1_000)
    assert.deepEqual(told(), ['press_key', 'cancelled'])
    // And nothing a viewer does after it left starts a driver of its own.
    input.key(true, 0xff0d)
    await wait(300)
    assert.deepEqual(told(), ['press_key', 'cancelled'])
  } finally {
    // This one only pretended not to hear its host stop it.
    process.kill(Number(readFileSync(`${driver}.pid`, 'utf8')), 'SIGKILL')
  }
})

test('a moving pointer goes on at once, and only its newest position waits for the driver', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cua-driver-'))
  const driver = path.join(dir, 'cua-driver.exe')

  writeFileSync(driver, FAKE_DRIVER, { mode: 0o755 })
  const input = new WindowsInput(driver)
  const told = () =>
    existsSync(`${driver}.log`) ? readFileSync(`${driver}.log`, 'utf8').trim().split('\n') : []

  try {
    // The first move has no rate to wait for; the two behind it arrive while it is in flight.
    input.pointer(0, 1, 1)
    input.pointer(0, 2, 2)
    input.pointer(0, 3, 3)
    for (let i = 0; i < 500 && told().length < 2; i++) await wait(10)
    // Longer than the driver takes to answer, so a third move would have gone by now.
    await wait(600)
    assert.deepEqual(told(), ['move_cursor 1', 'move_cursor 3'])
  } finally {
    input.close()
    process.kill(Number(readFileSync(`${driver}.pid`, 'utf8')), 'SIGKILL')
  }
})

test('a click drops the move still waiting, so it never lands at a stale position', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cua-driver-'))
  const driver = path.join(dir, 'cua-driver.exe')

  writeFileSync(driver, FAKE_DRIVER, { mode: 0o755 })
  const input = new WindowsInput(driver)
  const told = () =>
    existsSync(`${driver}.log`) ? readFileSync(`${driver}.log`, 'utf8').trim().split('\n') : []

  try {
    input.pointer(0, 1, 1)
    input.pointer(0, 2, 2)
    input.pointer(0, 3, 3)
    // Pressed and released where the pointer is now, while moves 2 and 3 waited behind the first.
    input.pointer(1, 3, 3)
    input.pointer(0, 3, 3)
    for (let i = 0; i < 500 && told().length < 2; i++) await wait(10)
    // Longer than the driver takes to answer, so a waiting move would have gone by now.
    await wait(600)
    assert.deepEqual(told(), ['move_cursor 1', 'click'])
  } finally {
    input.close()
    process.kill(Number(readFileSync(`${driver}.pid`, 'utf8')), 'SIGKILL')
  }
})
