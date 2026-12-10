import { createHash } from 'node:crypto'

/** A process listening on a TCP port. `cwd` is filled in after the listen list. */
export type Listener = {
  pid: number
  port: number
  command: string
  cwd: string
}

/** What a listening process is. An app has a window of its own; a process that
 *  may still become one is unsettled and is asked again. */
export type ProcessInfo = {
  args: string
  app: string
  bundle: string
  unsettled: boolean
}

export const EMPTY_PROCESS: ProcessInfo = { args: '', app: '', bundle: '', unsettled: false }

const DEBUG_PORT = /--remote-debugging-port(?:=|\s+)(\d+)/gu

/** Whether this process was told to serve the Chrome DevTools protocol on `port`. */
export function debugsOn(proc: ProcessInfo, port: number): boolean {
  for (const match of proc.args.matchAll(DEBUG_PORT)) {
    if (Number(match[1]) === port) return true
  }

  return false
}

export function truncateName(name: string): string {
  const chars = Array.from(name)

  return chars.length > 64 ? chars.slice(0, 64).join('') : name
}

function keyOf(value: string): string {
  return `detected:${createHash('sha256').update(value).digest().subarray(0, 8).toString('hex')}`
}

/** Stable across restarts of the same server, and carries no local path. */
export function detectedKey(root: string, port: number): string {
  return keyOf(`${root}\0${String(port)}`)
}

/** Stable across restarts of the same app, whatever ports it listens on. */
export function detectedAppKey(root: string, proc: Pick<ProcessInfo, 'app' | 'bundle'>): string {
  return keyOf(`${root}\0app\0${proc.bundle || proc.app}`)
}

/** `ps -o pid=,args=` into pid → process. */
export function parsePsArgs(out: string): Map<number, ProcessInfo> {
  const procs = new Map<number, ProcessInfo>()

  for (const line of out.split('\n')) {
    const trimmed = line.trim()

    if (!trimmed) continue
    const space = trimmed.indexOf(' ')
    const pidField = space < 0 ? trimmed : trimmed.slice(0, space)
    const pid = Number(pidField)

    if (!Number.isInteger(pid) || pid <= 0) continue
    const args = space < 0 ? '' : trimmed.slice(space + 1).trim()

    procs.set(pid, { args, app: '', bundle: '', unsettled: false })
  }

  return procs
}

export function portFromAddress(addr: string): number {
  let value = addr.trim()
  const arrow = value.indexOf('->')

  if (arrow >= 0) value = value.slice(0, arrow)
  const colon = value.lastIndexOf(':')

  if (colon < 0) return 0
  const port = Number(value.slice(colon + 1))

  if (!Number.isInteger(port) || port <= 0 || port > 65535) return 0

  return port
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpcn`. */
export function parseLsofListeners(out: string): Listener[] {
  const listeners: Listener[] = []
  const seen = new Set<string>()
  let pid = 0
  let command = ''

  for (const line of out.split('\n')) {
    if (!line) continue
    const rest = line.slice(1)

    if (line.startsWith('p')) {
      pid = Number(rest)
      command = ''
    } else if (line.startsWith('c')) {
      command = rest
    } else if (line.startsWith('n')) {
      const port = portFromAddress(rest)
      const id = `${String(pid)}:${String(port)}`

      if (pid > 0 && port > 0 && !seen.has(id)) {
        seen.add(id)
        listeners.push({ pid, port, command, cwd: '' })
      }
    }
  }

  return listeners
}

/** `lsof -a -d cwd -Fpn` into pid → cwd. */
export function parseLsofCwd(out: string): Map<number, string> {
  const cwds = new Map<number, string>()
  let pid = 0

  for (const line of out.split('\n')) {
    if (!line) continue
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid > 0) cwds.set(pid, line.slice(1))
  }

  return cwds
}

/** `/proc/net/tcp{,6}` into socket inode → listening port. */
export function parseProcNetTCP(out: string, into: Map<string, number>): void {
  for (const line of out.split('\n')) {
    const fields = line.trim().split(/\s+/u)

    // sl local_address rem_address st … inode
    if (fields.length < 10 || fields[3] !== '0A') continue
    const local = fields[1] ?? ''
    const colon = local.lastIndexOf(':')

    if (colon < 0) continue
    const port = Number.parseInt(local.slice(colon + 1), 16)

    if (!Number.isInteger(port) || port <= 0) continue
    const inode = fields[9]

    if (inode && inode !== '0') into.set(inode, port)
  }
}
