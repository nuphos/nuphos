import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { spawnQuickTunnel } from './dev-quick-tunnel.ts'

// A fake `cloudflared` first on PATH writes the quick-tunnel URL across two
// separate stdout writes (split at the chunk boundary), exactly the case the
// single-chunk regex on the parent missed. spawnQuickTunnel (the real spawn
// path, not mocked) must still assemble the URL and resolve; on the parent the
// single-chunk regex never sees the whole URL, so it resolves to null after
// the 20 s timeout.
test('spawnQuickTunnel finds a URL split across chunks via a fake cloudflared', async () => {
  const binDir = mkdtempSync(join(tmpdir(), 'nuphos-quick-tunnel-test-'))
  const cloudflared = join(binDir, 'cloudflared')
  // The URL itself is split across two writes: first the host half, then
  // (after a delay, so they land as separate stdout chunks) the domain half.
  writeFileSync(
    cloudflared,
    `#!/usr/bin/env bash
echo '    |  Your quick Tunnel has been created! Visit it at:'
sleep 2
echo -n 'https://split-quick'
sleep 2
echo '.trycloudflare.com  |'
sleep 1
`,
  )
  chmodSync(cloudflared, 0o755)
  test.after(() => rmSync(binDir, { recursive: true, force: true }))

  const oldPath = process.env.PATH
  process.env.PATH = `${binDir}:${oldPath}`
  try {
    const { proc, url } = await spawnQuickTunnel(9999)
    proc.kill('SIGTERM')
    assert.equal(url, 'https://split-quick.trycloudflare.com')
  } finally {
    process.env.PATH = oldPath
  }
})
