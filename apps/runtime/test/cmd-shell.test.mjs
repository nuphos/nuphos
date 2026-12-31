import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cmdShell } from '../image/cmd-shell.mjs'

test('an ordinary executable is launched as it is', () => {
  assert.deepEqual(cmdShell('/usr/local/bin/dsh', ['--version']), {
    file: '/usr/local/bin/dsh',
    args: ['--version'],
    shell: false,
  })
  assert.deepEqual(cmdShell('C:\\Program Files\\nodejs\\node.exe'), {
    file: 'C:\\Program Files\\nodejs\\node.exe',
    args: [],
    shell: false,
  })
})

test('a .cmd is quoted for the shell it needs', () => {
  // Without the quotes cmd.exe splits this at its spaces and reports dsh missing (#5250).
  assert.deepEqual(
    cmdShell(
      'C:\\Program Files\\nodejs\\dsh.cmd',
      [
        '--profile',
        'acp',
        '--patch',
        'C:\\Users\\Ada Lovelace\\AppData\\Local\\Temp\\sign-in.patch.yml',
      ],
      'win32',
    ),
    {
      file: '"C:\\Program Files\\nodejs\\dsh.cmd"',
      args: [
        '"--profile"',
        '"acp"',
        '"--patch"',
        '"C:\\Users\\Ada Lovelace\\AppData\\Local\\Temp\\sign-in.patch.yml"',
      ],
      shell: true,
    },
  )
})

test('an argument of its own keeps the quotes it carries', () => {
  // Codex is passed a TOML string, whose quotes are part of the value.
  assert.deepEqual(
    cmdShell('codex.cmd', ['-c', 'cli_auth_credentials_store="file"'], 'win32').args,
    ['"-c"', '"cli_auth_credentials_store=\\"file\\""'],
  )
})

test('a .cmd starts without a shell on macOS and Linux, its arguments as given', () => {
  for (const platform of ['darwin', 'linux'])
    assert.deepEqual(cmdShell('/opt/agent.cmd', ['$(id)', '`id`', '";id;"'], platform), {
      file: '/opt/agent.cmd',
      args: ['$(id)', '`id`', '";id;"'],
      shell: false,
    })
})
