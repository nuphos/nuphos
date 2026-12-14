import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import {
  AGENT_COMMAND,
  BOX_INSTALL_COMMAND,
  BOX_MOUNTS_COMMAND,
  BOX_RUNTIME_UPDATE_COMMAND,
  BOX_UPDATE_COMMAND,
} from '@/lib/agent/devices/box-instabox-client'

import { boxUpdateStatus, requestBoxUpdate } from './box-update'

import type { BoxUpdateDeps } from './box-update'
import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/box-update.test.ts

const claude = localRuntimeId({ userId: 'u1', deviceId: 'box-1', provider: 'claude-code' })
const codex = localRuntimeId({ userId: 'u1', deviceId: 'box-1', provider: 'codex' })
const status = (cliVersion?: string) =>
  ({
    agents: { 'claude-code': { version: 'claude-code 2.1.0' }, codex: {} },
    ...(cliVersion ? { cliVersion } : {}),
  }) as unknown as LocalRuntimeStatus

function deps(overrides: Partial<BoxUpdateDeps> = {}) {
  const calls = { updated: 0, marked: 0, targets: [] as string[], agents: [] as unknown[] }
  const value: BoxUpdateDeps = {
    isBox: async () => true,
    canManage: async (actorId) => actorId === 'admin',
    status: async () => status('0.4.0'),
    latestVersion: async () => ({ version: '0.5.0', url: 'https://example.test/cli-v0.5.0' }),
    latestAgentVersions: async () => ({ 'claude-code': '2.2.0', codex: '0.9.0' }),
    update: async (_ref, target) => {
      calls.updated++
      calls.targets.push(target)
    },
    updateAgent: async (ref, actor, provider) => {
      calls.agents.push({ deviceId: ref.deviceId, ...actor, provider })
    },
    markUpdating: async () => {
      // Noted only once the update command started.
      expect(calls.updated).toBe(1)
      calls.marked++
    },
    ...overrides,
  }

  return { value, calls }
}

const host = (agentUpdate: LocalRuntimeStatus['agentUpdate']) =>
  deps({
    status: async () =>
      ({
        cliVersion: '0.4.0',
        agents: {
          'claude-code': { version: 'claude-code 2.1.0' },
          codex: { version: 'codex 0.8.0' },
          // Grok updates itself, so no Update names it alone.
          grok: { version: 'grok 1.0.0' },
          opencode: {},
        },
        agentUpdate,
      }) as unknown as LocalRuntimeStatus,
  }).value

describe('Box update', () => {
  test('a Box agent compares the CLI its host reports with the newest CLI release', async () => {
    expect(await boxUpdateStatus(claude, deps().value)).toEqual({
      state: 'available',
      currentVersion: '0.4.0',
      latestVersion: '0.5.0',
      releaseUrl: 'https://example.test/cli-v0.5.0',
      // Each agent CLI the host reports a version for, beside its latest release.
      agents: [{ provider: 'claude-code', currentVersion: '2.1.0', latestVersion: '2.2.0' }],
    })
    const current = deps({ status: async () => status('0.5.0') }).value

    expect((await boxUpdateStatus(claude, current))?.state).toBe('current')
    // An older host that does not report its CLI cannot be compared.
    const old = deps({ status: async () => status() }).value

    expect((await boxUpdateStatus(claude, old))?.state).toBe('unknown')
    // Not a Box, or a Box that is away: no update to show.
    expect(await boxUpdateStatus(claude, deps({ isBox: async () => false }).value)).toBeUndefined()
    expect(
      await boxUpdateStatus(claude, deps({ status: async () => undefined }).value),
    ).toBeUndefined()
  })

  test('updating restarts the host at once, without asking whether a turn is running', async () => {
    const update = deps()

    expect(await requestBoxUpdate('t1', codex, 'admin', 'all', update.value)).toEqual({
      version: '0.5.0',
    })
    expect(update.calls.updated).toBe(1)
    // A request without a target updates everything, as before.
    expect(update.calls.targets).toEqual(['all'])
    // Every viewer of the Box sees it updating rather than offline.
    expect(update.calls.marked).toBe(1)
  })

  test('an update that started is reported as started even when noting it fails', async () => {
    const unnoted = deps({
      markUpdating: async () => {
        throw new Error('database is down')
      },
    })

    expect(await requestBoxUpdate('t1', codex, 'admin', 'all', unnoted.value)).toEqual({
      version: '0.5.0',
    })
    expect(unnoted.calls.updated).toBe(1)
  })

  test('an update is refused for a personal computer, another team’s Box, an away Box, or no known release', async () => {
    const refused = async (overrides: Partial<BoxUpdateDeps>, actorId = 'admin') => {
      const attempt = deps(overrides)

      await requestBoxUpdate('t1', claude, actorId, 'all', attempt.value).catch(
        (error: unknown) => {
          expect(attempt.calls.updated).toBe(0)
          expect(attempt.calls.marked).toBe(0)
          throw error
        },
      )
    }

    await expect(refused({ isBox: async () => false })).rejects.toMatchObject({
      status: 409,
      code: 'runtime_not_managed',
    })
    // Not an administrator of this Box's team (or another team's Box): not found.
    await expect(refused({}, 'someone-else')).rejects.toMatchObject({
      status: 404,
      code: 'device_not_found',
    })
    await expect(refused({ status: async () => undefined })).rejects.toMatchObject({
      code: 'runtime_offline',
    })
    await expect(refused({ latestVersion: async () => null })).rejects.toMatchObject({
      code: 'runtime_release_unavailable',
    })
    // The id is parsed, never passed on: one carrying shell syntax names no Box at all.
    const injected = deps()

    await expect(
      requestBoxUpdate('t1', 'local_u1_box-1;reboot', 'admin', 'all', injected.value),
    ).rejects.toMatchObject({ code: 'runtime_not_managed' })
    expect(injected.calls.updated).toBe(0)
  })

  test('a host that updates one CLI by itself names what each Update can install, and its progress', async () => {
    const updating = await boxUpdateStatus(claude, host({ updating: 'codex' }))

    expect(updating?.targets).toEqual(['runtime', 'claude-code', 'codex'])
    expect(updating?.agents).toEqual([
      { provider: 'claude-code', currentVersion: '2.1.0', latestVersion: '2.2.0' },
      { provider: 'codex', currentVersion: '0.8.0', latestVersion: '0.9.0', updating: true },
      { provider: 'grok', currentVersion: '1.0.0', latestVersion: undefined },
    ])
    const failed = await boxUpdateStatus(
      claude,
      host({ error: { provider: 'claude-code', message: 'npm error code EACCES' } }),
    )

    expect(failed?.agents[0]).toMatchObject({ error: 'npm error code EACCES' })
    expect(failed?.agents[1]).not.toHaveProperty('updating')
  })

  test('one agent CLI is updated by the host alone; an older host is told to update everything', async () => {
    const able = { ...status('0.4.0'), agentUpdate: {} } as LocalRuntimeStatus
    const one = deps({ status: async () => able, latestVersion: async () => null })

    expect(await requestBoxUpdate('t1', claude, 'admin', 'codex', one.value)).toEqual({
      target: 'codex',
    })
    // As the administrator who asked, and nothing else restarts.
    expect(one.calls.agents).toEqual([
      { deviceId: 'box-1', actorId: 'admin', teamId: 't1', provider: 'codex' },
    ])
    expect(one.calls.updated).toBe(0)
    expect(one.calls.marked).toBe(0)
    const old = deps()

    await expect(requestBoxUpdate('t1', claude, 'admin', 'codex', old.value)).rejects.toMatchObject(
      { status: 409, code: 'agent_update_unsupported' },
    )
    expect(old.calls.agents).toEqual([])
    const stranger = deps({ status: async () => able })

    await expect(
      requestBoxUpdate('t1', claude, 'someone-else', 'pi', stranger.value),
    ).rejects.toMatchObject({ status: 404 })
    expect(stranger.calls.agents).toEqual([])
  })

  test('updating Nuphos alone restarts the host and leaves every agent CLI as it is', async () => {
    const runtime = deps()

    expect(await requestBoxUpdate('t1', claude, 'admin', 'runtime', runtime.value)).toEqual({
      version: '0.5.0',
    })
    expect(runtime.calls.targets).toEqual(['runtime'])
    expect(runtime.calls.marked).toBe(1)
    const lines = BOX_RUNTIME_UPDATE_COMMAND.split('\n')
    const full = BOX_UPDATE_COMMAND.split('\n')

    // The same update, without the agents' step: no npm, no agent installs, nothing to wait for.
    expect(lines.slice(0, 3)).toEqual(full.slice(0, 3))
    expect(lines.at(-1)).toBe(AGENT_COMMAND)
    expect(lines.filter((line) => !full.includes(line))).toEqual([])
    expect(BOX_RUNTIME_UPDATE_COMMAND).toContain('curl -fsSL https://nuphos.ai/install | sh')
    expect(BOX_RUNTIME_UPDATE_COMMAND).toContain('exec 9>"$HOME/.nuphos-install.lock" && flock 9')
    for (const agents of ['npm i -g', '& agents=$!', 'wait $agents', 'command -v grok'])
      expect(BOX_RUNTIME_UPDATE_COMMAND).not.toContain(agents)
    expect(BOX_UPDATE_COMMAND).toContain('npm i -g')
  })

  test('the update installs the newest CLI, drops generated panels and always restarts the host', () => {
    // One install step for create and update: it always fetches the newest CLI.
    expect(BOX_INSTALL_COMMAND).toContain('curl -fsSL https://nuphos.ai/install | sh')
    expect(BOX_INSTALL_COMMAND).not.toContain('command -v nuphos')
    const lines = BOX_UPDATE_COMMAND.split('\n')

    // The host is stopped first (its service, so it does not start again mid-install), killed if
    // it hangs, and started last, even when the install fails.
    expect(lines[0]).toBe('systemctl --user stop nuphos-agent 2>/dev/null')
    expect(lines[1]).toContain('pkill -f "[h]ost.mjs"')
    expect(lines[2]).toBe('pkill -9 -f "[h]ost.mjs"')
    expect(lines.at(-1)).toBe(AGENT_COMMAND)
    // A Box with the service starts it; one whose CLI predates it runs the host as before.
    expect(AGENT_COMMAND).toMatch(/systemctl --user start nuphos-agent 2>\/dev\/null \|\| pgrep/)
    expect(BOX_UPDATE_COMMAND).toContain(`(\n${BOX_INSTALL_COMMAND}\n${BOX_MOUNTS_COMMAND}`)
    // Only session panels without the browser launcher are dropped.
    expect(BOX_UPDATE_COMMAND).toContain('grep -L web-browser.desktop')
  })

  test('the host waits only for the agents and the CLI, fetched side by side', () => {
    expect(BOX_INSTALL_COMMAND).toContain('& agents=$!')
    // The last step under the install lock (box-install-lock.test.ts).
    expect(BOX_INSTALL_COMMAND.split('\n').at(-2)).toBe('wait $agents')
    expect(BOX_INSTALL_COMMAND).toContain('command -v grok')
    expect(BOX_INSTALL_COMMAND).not.toContain('/etc/fstab')
  })

  test('every update installs the latest npm agents, and keeps the installed ones when npm fails', () => {
    const line = BOX_INSTALL_COMMAND.split('\n').find((entry) => entry.includes('npm i -g'))
    const run = (npm: string, bins: string[]) => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'box-npm-'))
      const bin = path.join(home, 'bin')

      execFileSync('/bin/mkdir', [bin])
      writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\necho "$@" >> "$HOME/npm.log"\n${npm}\n`, {
        mode: 0o755,
      })
      for (const name of bins) writeFileSync(path.join(bin, name), '#!/bin/sh\n', { mode: 0o755 })
      try {
        execFileSync('/bin/bash', ['-ec', line ?? 'false'], {
          env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
        })

        return { ok: true, npm: readFileSync(path.join(home, 'npm.log'), 'utf8') }
      } catch {
        return { ok: false, npm: '' }
      }
    }
    const installed = ['claude', 'codex', 'opencode', 'pi']

    // Installed CLIs are not skipped: each package goes to its latest release.
    expect(run('exit 0', installed)).toMatchObject({ ok: true })
    expect(run('exit 0', installed).npm).toContain(
      'i -g @anthropic-ai/claude-code@latest @openai/codex@latest opencode-ai@latest @earendil-works/pi-coding-agent@latest',
    )
    // An unreachable registry keeps the CLIs already there, but a fresh Box needs them all.
    expect(run('exit 1', installed).ok).toBe(true)
    expect(run('exit 1', ['claude', 'codex', 'opencode']).ok).toBe(false)
  })

  test('/tmp, /var/tmp and an empty Docker are bound to /data once, however often the install runs', () => {
    const lines = BOX_MOUNTS_COMMAND.split('\n').filter((entry) => entry.includes('/etc/fstab'))
    const fstab = path.join(mkdtempSync(path.join(os.tmpdir(), 'box-fstab-')), 'fstab')

    writeFileSync(fstab, '/dev/vdb  /data  ext4  defaults,nofail 0 2\n')
    const script = lines.join('\n').replaceAll('/etc/fstab', fstab).replaceAll('sudo ', '')
    // A fake `docker` on PATH, so the host's own Docker never decides the outcome.
    const withDocker = (images: string) => {
      const bin = mkdtempSync(path.join(os.tmpdir(), 'box-bin-'))

      writeFileSync(
        path.join(bin, 'docker'),
        `#!/bin/sh\n[ "$1" = images ] && echo ${images}\n:\n`,
        {
          mode: 0o755,
        },
      )

      return { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }
    }

    execFileSync('/bin/bash', ['-ec', `${script}\n${script}`], withDocker(''))
    const binds = readFileSync(fstab, 'utf8')
      .split('\n')
      .filter((entry) => entry.includes(' bind,'))

    expect(binds).toEqual([
      '/data/tmp /tmp none bind,nofail,x-systemd.requires-mounts-for=/data 0 0',
      '/data/var-tmp /var/tmp none bind,nofail,x-systemd.requires-mounts-for=/data 0 0',
      '/data/docker /var/lib/docker none bind,nofail,x-systemd.requires-mounts-for=/data,x-systemd.before=docker.service 0 0',
      '/data/containerd /var/lib/containerd none bind,nofail,x-systemd.requires-mounts-for=/data,x-systemd.before=containerd.service 0 0',
    ])
    expect(BOX_MOUNTS_COMMAND).not.toContain('systemctl mask')
    // A Docker that already holds images or volumes keeps them where they are.
    writeFileSync(fstab, '/dev/vdb  /data  ext4  defaults,nofail 0 2\n')
    execFileSync('/bin/bash', ['-ec', script], withDocker('sha256:abc'))
    expect(readFileSync(fstab, 'utf8')).not.toContain('/var/lib/docker')
  })

  test('the update empties a written AGENTS.md and keeps its links, never one someone edited', () => {
    const cleanup = BOX_UPDATE_COMMAND.split('\n').find((line) => line.includes('AGENTS.md'))
    const run = (setup: string) => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'box-home-'))

      for (const [name, text] of Object.entries(WRITTEN_AGENTS))
        writeFileSync(path.join(home, `${name}.md`), text)
      execFileSync('/bin/bash', ['-ec', `mkdir -p .claude .codex; ${setup}`], { cwd: home })
      execFileSync('/bin/bash', ['-ec', cleanup ?? 'false'], {
        env: { ...process.env, HOME: home },
      })

      // Each instruction file as a link, its size, or absent.
      return ['AGENTS.md', '.claude/CLAUDE.md', '.codex/AGENTS.md'].map((file) => {
        const full = path.join(home, file)

        if (!existsSync(full)) return `${file}:absent`

        return lstatSync(full).isSymbolicLink()
          ? `${file}:link`
          : `${file}:${String(statSync(full).size)}`
      })
    }
    const links =
      'ln -s "$PWD/AGENTS.md" .claude/CLAUDE.md; ln -s "$PWD/AGENTS.md" .codex/AGENTS.md'
    const emptied = ['AGENTS.md:0', '.claude/CLAUDE.md:link', '.codex/AGENTS.md:link']

    // What the image and what instabox wrote are emptied in place; the links keep pointing at it.
    for (const name of Object.keys(WRITTEN_AGENTS))
      expect(run(`cp ${name}.md AGENTS.md; ${links}`)).toEqual(emptied)
    // Edited in place, links untouched: the team's instructions stay.
    const edited = run(`cp image.md AGENTS.md; echo '- Our rule' >> AGENTS.md; ${links}`)

    expect(edited).toEqual([
      `AGENTS.md:${String(WRITTEN_AGENTS.image.length + '- Our rule\n'.length)}`,
      '.claude/CLAUDE.md:link',
      '.codex/AGENTS.md:link',
    ])
    expect(run('echo mine > AGENTS.md; echo own > .claude/CLAUDE.md')).toEqual([
      'AGENTS.md:5',
      '.claude/CLAUDE.md:4',
      '.codex/AGENTS.md:absent',
    ])
    expect(run(':')).toEqual([
      'AGENTS.md:absent',
      '.claude/CLAUDE.md:absent',
      '.codex/AGENTS.md:absent',
    ])
  })
})

/** Each ~/AGENTS.md that was written for agents, byte for byte (their sha256 are in IMAGE_AGENTS_SHA256). */
const WRITTEN_AGENTS = {
  /** The Nuphos Box image's. */
  image: `# Agent notes

You are running on a Nuphos Box: a Linux VM in the cloud that runs this team's
Nuphos agents. People talk to you through Nuphos; nobody uses this machine's
own console. Work in /data/workspace.

- Anything visual (a web page, a browser, a GUI app): use the desktop tools
  (the \`nuphos-desktop\` MCP server: get_app_state, click, type_text, ...).
  The first call starts this conversation's own desktop, and the person
  watches it live in Nuphos. Do not start X, Xvnc or a browser on DISPLAY=:1
  from the shell; that display is not used for conversations.
- ~/MACHINE.md lists the machine's size, what survives a stop, and the
  installed tools. Ignore its notes about the instabox dashboard, its
  Computer tab and display :1; they do not apply on a Nuphos Box.
`,
  /** What instabox writes wherever ~/AGENTS.md is missing. */
  instabox: `# Agent notes

You are running on an instabox sandbox, a Linux VM in the cloud. Nobody is at
its screen and it has no public address. Read ~/MACHINE.md for its ID, size,
what survives a stop, and the tools installed. Work in /data/workspace.

People watch this machine's desktop on the dashboard's Computer tab. While
it runs, browsers Playwright or Puppeteer launch from a new shell show there
(DISPLAY=:1, headed); INSTABOX_HEADLESS=1 keeps them headless.
`,
}
