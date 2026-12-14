// The connect script carries the promises Nuphos makes to a customer's
// security review. They are one careless edit away from silently going away,
// and nothing else in CI would notice, so pin them here.
import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'

const scriptsDir = path.join(getBuiltinSkillsDirectory(), 'tailnet-ssh', 'scripts')
const connect = readFileSync(path.join(scriptsDir, 'connect.sh'), 'utf8')

function runBashScript(
  scriptPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // Test helper injects a temporary binDir into env.PATH to stub tailscale/tailscaled.
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    const child = spawn('bash', [scriptPath, ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (status) => {
      resolve({ status, stdout, stderr })
    })
  })
}

describe('tailnet-ssh connect.sh', () => {
  test('joins with inbound connections refused', () => {
    expect(connect).toContain('--shields-up')
  })

  test('runs without a TUN device so a plain sandbox pod can host it', () => {
    expect(connect).toContain('--tun=userspace-networking')
  })

  test('keeps no node identity on disk', () => {
    expect(connect).toContain('--state=mem:')
  })

  test('detaches the daemon so it survives the exec that started it', () => {
    expect(connect).toMatch(/setsid\s+nohup\s+tailscaled/)
  })

  test('consumes the auth key from a file and deletes it', () => {
    expect(connect).toContain('--auth-key="file:${keyfile}"')
    expect(connect).toContain('rm -f "$keyfile"')
  })

  // The session env file is sourced into the agent's shell; an auth key in it
  // would outlive the join and be readable by every later command.
  test('never writes the auth key into the sourced env file', () => {
    const envBlock = connect.slice(connect.indexOf('session.env'))

    expect(envBlock).not.toContain('NUPHOS_TAILNET_AUTH_KEY')
    expect(envBlock).not.toMatch(/export\s+\w*AUTH_KEY/)
  })

  // `Host 100.*` would also capture unrelated 100.0.0.0/8 addressing and route
  // it through this node's bridge; Tailscale only owns 100.64.0.0/10.
  test('scopes the ssh ProxyCommand to the tailnet CGNAT range', () => {
    expect(connect).toContain('seq 64 127')
    expect(connect).not.toContain('Host 100.* ')
    expect(connect).toContain('*.ts.net')
  })

  // A block left behind after disconnect points every later tailnet ssh at a
  // ProxyCommand whose socket is gone.
  test('delimits the ssh config block so disconnect can remove exactly it', () => {
    const disconnect = readFileSync(path.join(scriptsDir, 'disconnect.sh'), 'utf8')

    expect(connect).toContain('SSH_CONFIG_MARKER=')
    expect(connect).toContain('SSH_CONFIG_END=')
    expect(disconnect).toContain('>>> nuphos-tailnet-ssh >>>')
    expect(disconnect).toContain('<<< nuphos-tailnet-ssh <<<')
  })

  test('derives a short shared socket path under a 97-char session HOME', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ts-sock-test-'))
    const padLen = Math.max(1, 97 - root.length - 1)
    const fakeHome = path.join(root, 'h'.repeat(padLen))
    const binDir = path.join(root, 'bin')
    const logFile = path.join(root, 'tailscale-args.log')
    const joinedFile = path.join(root, 'joined')
    const daemonPidFile = path.join(root, 'tailscaled.pid')
    let derivedSock: string | undefined

    const server = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          authKey: 'tskey-auth-test',
          tag: 'tag:test',
          hostname: 'sandbox-test',
        }),
      )
    })

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address()

    if (!address || typeof address === 'string') {
      throw new Error('Expected ephemeral HTTP server port')
    }

    try {
      expect(fakeHome).toHaveLength(97)

      mkdirSync(path.join(fakeHome, '.ssh'), { recursive: true })
      mkdirSync(binDir, { recursive: true })

      const sshConfigPath = path.join(fakeHome, '.ssh', 'config')

      writeFileSync(
        sshConfigPath,
        [
          '# >>> nuphos-tailnet-ssh >>>',
          'Host 100.64.* *.ts.net',
          '  ProxyCommand tailscale --socket=/stale/old/tailscaled.sock nc %h %p',
          '# <<< nuphos-tailnet-ssh <<<',
          '',
        ].join('\n'),
        'utf8',
      )

      const mockTailscaled = path.join(binDir, 'tailscaled')

      writeFileSync(
        mockTailscaled,
        [
          '#!/usr/bin/env bash',
          'sock=""',
          'for arg in "$@"; do',
          '  case "$arg" in',
          '    --socket=*) sock="${arg#--socket=}" ;;',
          '  esac',
          'done',
          `printf '%s\\n' "$$" > "${daemonPidFile}"`,
          'exec python3 -c "import socket, sys, time; s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen(1); time.sleep(30)" "$sock"',
          '',
        ].join('\n'),
        'utf8',
      )
      chmodSync(mockTailscaled, 0o755)

      const mockTailscale = path.join(binDir, 'tailscale')

      writeFileSync(
        mockTailscale,
        [
          '#!/usr/bin/env bash',
          `printf '%s\\n' "$*" >> "${logFile}"`,
          'cmd=""',
          'has_json=0',
          'for arg in "$@"; do',
          '  case "$arg" in',
          '    --json) has_json=1 ;;',
          '    --*) ;;',
          '    *) if [ -z "$cmd" ]; then cmd="$arg"; fi ;;',
          '  esac',
          'done',
          'case "$cmd" in',
          '  status)',
          '    if [ "$has_json" -eq 1 ]; then',
          '      printf \'{"Peer":{}}\\n\'',
          '      exit 0',
          '    fi',
          `    [ -f "${joinedFile}" ]`,
          '    exit $?',
          '    ;;',
          '  up)',
          `    touch "${joinedFile}"`,
          '    exit 0',
          '    ;;',
          '  logout)',
          `    rm -f "${joinedFile}"`,
          '    exit 0',
          '    ;;',
          'esac',
          '',
        ].join('\n'),
        'utf8',
      )
      chmodSync(mockTailscale, 0o755)

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: fakeHome,
        NUPHOS_BACKEND_URL: `http://127.0.0.1:${String(address.port)}`,
        NUPHOS_TOKEN: 'test-token',
      }

      env.PATH = [binDir, process.env.PATH ?? ''].filter(Boolean).join(':')

      const connectRes = await runBashScript(
        path.join(scriptsDir, 'connect.sh'),
        ['team-1', 'client-1'],
        env,
      )

      expect(connectRes.stderr).toBe('')
      expect(connectRes.status).toBe(0)
      expect(connectRes.stdout).toContain('Joined as sandbox-test (tag:test).')
      expect(existsSync(path.join(fakeHome, '.tailnet-ssh'))).toBe(true)

      const connectLines = readFileSync(logFile, 'utf8').trim().split('\n')
      const connectSockMatch = connectLines[0]?.match(/--socket=(\S+)/)
      const sockPath = connectSockMatch?.[1]

      expect(sockPath).toBeDefined()

      if (!sockPath) {
        throw new Error('Expected --socket argument in tailscale invocation')
      }

      derivedSock = sockPath

      expect(Buffer.byteLength(derivedSock, 'utf8')).toBeLessThan(107)
      expect(derivedSock).not.toContain(fakeHome)

      const sockDir = path.dirname(derivedSock)
      // eslint-disable-next-line sonarjs/publicly-writable-directories -- Verifies connect.sh uses the private per-UID 0700 directory under /tmp.
      const expectedDirPrefix = '/tmp/nuphos-ts-'

      expect(sockDir.startsWith(expectedDirPrefix)).toBe(true)
      expect(statSync(sockDir).mode & 0o777).toBe(0o700)

      const updatedSshConfig = readFileSync(sshConfigPath, 'utf8')

      expect(updatedSshConfig).not.toContain('/stale/old/tailscaled.sock')
      expect(updatedSshConfig).toContain(`ProxyCommand tailscale --socket=${derivedSock} nc %h %p`)

      writeFileSync(logFile, '', 'utf8')

      const disconnectRes = await runBashScript(path.join(scriptsDir, 'disconnect.sh'), [], env)

      expect(disconnectRes.status).toBe(0)

      const disconnectLines = readFileSync(logFile, 'utf8').trim().split('\n')
      const disconnectSockMatch = disconnectLines[0]?.match(/--socket=(\S+)/)

      expect(disconnectSockMatch?.[1]).toBe(derivedSock)
      expect(existsSync(derivedSock)).toBe(false)
      expect(existsSync(path.join(fakeHome, '.tailnet-ssh'))).toBe(false)
      expect(readFileSync(sshConfigPath, 'utf8')).not.toContain('>>> nuphos-tailnet-ssh >>>')
    } finally {
      server.close()

      if (existsSync(daemonPidFile)) {
        const pid = Number(readFileSync(daemonPidFile, 'utf8').trim())

        if (Number.isInteger(pid) && pid > 0) {
          try {
            process.kill(pid, 'SIGTERM')
          } catch {
            // Process already exited during disconnect.
          }
        }
      }

      if (derivedSock && existsSync(derivedSock)) {
        rmSync(derivedSock, { force: true })
      }

      rmSync(root, { recursive: true, force: true })
    }
  }, 15_000)

  test('refuses an unsafe symlink socket directory without chmodding target', async () => {
    const uid = process.getuid?.()

    if (uid === undefined) {
      return
    }

    const root = mkdtempSync(path.join(tmpdir(), 'ts-unsafe-dir-'))
    const fakeHome = path.join(root, 'home')
    const targetDir = path.join(root, 'target')
    const sockDir = `/tmp/nuphos-ts-${String(uid)}`
    const backupDir = path.join(root, 'existing-sock-dir')
    let hadExisting = false

    try {
      mkdirSync(fakeHome, { recursive: true })
      mkdirSync(targetDir, { recursive: true, mode: 0o755 })
      chmodSync(targetDir, 0o755)

      try {
        lstatSync(sockDir)
        renameSync(sockDir, backupDir)
        hadExisting = true
      } catch {
        // No pre-existing socket directory to back up.
      }

      symlinkSync(targetDir, sockDir)

      const res = await runBashScript(path.join(scriptsDir, 'connect.sh'), ['team-1', 'client-1'], {
        ...process.env,
        HOME: fakeHome,
        NUPHOS_TOKEN: 'test-token',
      })

      expect(res.status).not.toBe(0)
      expect(res.stderr).toContain(`Refusing unsafe socket directory: ${sockDir}`)
      expect(statSync(targetDir).mode & 0o777).toBe(0o755)
    } finally {
      rmSync(sockDir, { recursive: true, force: true })

      if (hadExisting) {
        renameSync(backupDir, sockDir)
      }

      rmSync(root, { recursive: true, force: true })
    }
  })
})
