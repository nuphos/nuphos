import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, test } from 'bun:test'

import {
  AGENT_COMMAND,
  BOX_INSTALL_COMMAND,
  BOX_MOUNTS_COMMAND,
  BOX_UPDATE_COMMAND,
} from './box-instabox-client'

// Run with: cd apps/backend && bun test src/lib/agent/devices/box-update-command.test.ts

describe('Box update command', () => {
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
