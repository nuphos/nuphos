import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { prepareAgentHome } from './agent-home.ts'
import { cursorKeychainLogin, cursorTokenUsable, linkOwnerLogin } from './owner-login-link.ts'

test('the prepared home links the owner login and nothing else of their config', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'owner-login-'))
  const owner = path.join(root, 'owner')
  const userDir = path.join(root, 'user')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(owner, '.grok'), { recursive: true })
  mkdirSync(path.join(owner, '.gemini', 'antigravity-cli'), { recursive: true })
  mkdirSync(path.join(owner, 'Library', 'Keychains'), { recursive: true })
  writeFileSync(path.join(owner, '.grok', 'auth.json'), '{"refresh":"x"}')
  writeFileSync(path.join(owner, '.grok', 'config.toml'), 'personal = true\n')
  writeFileSync(
    path.join(owner, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
    '{"token":"x"}',
  )
  const env = { HOME: owner }
  const grok = prepareAgentHome('grok', userDir, path.join(userDir, 'workspace'), env)
  const agy = prepareAgentHome('antigravity', userDir, path.join(userDir, 'workspace'), env)
  const cursor = prepareAgentHome('cursor', userDir, path.join(userDir, 'workspace'), env)

  assert.ok(grok && agy && cursor)
  assert.equal(readlinkSync(path.join(grok, '.grok', 'auth.json')), path.join(owner, '.grok', 'auth.json'))
  assert.equal(lstatSync(path.join(grok, '.grok', 'config.toml'), { throwIfNoEntry: false }), undefined)
  assert.equal(
    readlinkSync(path.join(agy, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')),
    path.join(owner, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
  )
  assert.equal(lstatSync(path.join(agy, 'Library'), { throwIfNoEntry: false }), undefined)
  if (process.platform === 'darwin')
    assert.equal(
      readlinkSync(path.join(cursor, 'Library', 'Keychains')),
      path.join(owner, 'Library', 'Keychains'),
    )
})

test('a login the owner does not have is left unlinked', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'owner-login-missing-'))
  const home = path.join(root, 'grok-home')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(home)
  linkOwnerLogin('grok', home, { HOME: path.join(root, 'owner') })
  assert.equal(lstatSync(path.join(home, '.grok', 'auth.json'), { throwIfNoEntry: false }), undefined)
})

function token(exp: number): string {
  const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url')

  return `header.${payload}.sig`
}

test('an expired Cursor access token is not a sign-in', () => {
  const now = Date.now() / 1000

  assert.equal(cursorTokenUsable(token(now + 3600)), true)
  assert.equal(cursorTokenUsable(token(now + 60)), false)
  assert.equal(cursorTokenUsable(token(now - 60)), false)
  assert.equal(cursorTokenUsable('not-a-jwt'), false)
})

test('a home with no login keychain is not a Cursor sign-in', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'cursor-keychain-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(await cursorKeychainLogin({ HOME: root }), false)
})
