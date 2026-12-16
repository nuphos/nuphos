import assert from 'node:assert/strict'
import test from 'node:test'

import { appLocation, bundlePath } from './app-location.ts'

const failing = (code?: string) => () => {
  throw Object.assign(new Error(code ?? 'denied'), { code })
}
const fs = (access?: () => void, existing: string[] = []) => ({
  accessSync: () => access?.(),
  existsSync: (p: unknown) => existing.includes(String(p)),
})

test('the bundle is three levels above the executable', () => {
  assert.equal(
    bundlePath('/Volumes/Nuphos/Nuphos.app/Contents/MacOS/Nuphos'),
    '/Volumes/Nuphos/Nuphos.app',
  )
  assert.equal(bundlePath('/usr/local/bin/electron'), null)
})

test('a writable copy updates as it is', () => {
  assert.deepEqual(appLocation('/Applications/Nuphos.app', fs()), { kind: 'writable' })
})

test('a copy on a disk image can move into Applications', () => {
  assert.deepEqual(appLocation('/Volumes/Nuphos/Nuphos.app', fs(failing('EROFS'))), {
    kind: 'read-only',
    movable: true,
  })
})

test('only a read-only volume counts, not a copy this user cannot write', () => {
  assert.deepEqual(appLocation('/Applications/Nuphos.app', fs(failing('EACCES'))), {
    kind: 'writable',
  })
})

const translocated = '/private/var/folders/x/T/AppTranslocation/0A1B/d/Nuphos.app'

test('a translocated copy moves when Applications has none to replace', () => {
  assert.deepEqual(appLocation(translocated, fs(failing('EROFS'))), {
    kind: 'read-only',
    movable: true,
  })
})

test('a translocated copy never trashes the copy in Applications it may have come from', () => {
  assert.deepEqual(appLocation(translocated, fs(failing('EROFS'), ['/Applications/Nuphos.app'])), {
    kind: 'read-only',
    movable: false,
  })
})
