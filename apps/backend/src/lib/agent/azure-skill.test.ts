import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'

const script = path.join(getBuiltinSkillsDirectory(), 'azure', 'scripts', 'setup-credentials.sh')

test('azure setup loads the token through a private env file', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'azure-skill-'))

  try {
    const curl = path.join(home, 'curl')

    writeFileSync(
      curl,
      `#!/usr/bin/env bash
while [ $# -gt 0 ]; do [ "$1" = -o ] && printf '{"accessToken":"fake-token","subscriptionId":"fake-sub"}' > "$2"; shift; done
cat >/dev/null
printf 200
`,
    )
    chmodSync(curl, 0o755)

    const setup = () =>
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      spawnSync('bash', [script, 'team', 'account'], {
        env: {
          PATH: `${home}:${process.env.PATH ?? ''}`,
          HOME: home,
          NUPHOS_TOKEN: 'fake',
          NUPHOS_BACKEND_URL: 'https://backend.invalid',
        },
        encoding: 'utf8',
      })
    const run = setup()
    const envFile = path.join(home, '.azure', 'nuphos.env')

    expect(run.status).toBe(0)
    expect(run.stdout + run.stderr).not.toContain('fake-token')
    expect(statSync(envFile).mode & 0o777).toBe(0o600)
    expect(readFileSync(envFile, 'utf8')).toBe(
      'export AZURE_ACCESS_TOKEN=fake-token\nexport AZURE_SUBSCRIPTION_ID=fake-sub\n',
    )

    writeFileSync(curl, '#!/usr/bin/env bash\ncat >/dev/null\nprintf 403\n')
    expect(setup().status).not.toBe(0)
    expect(existsSync(envFile)).toBe(false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
