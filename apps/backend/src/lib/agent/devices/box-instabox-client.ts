// The instabox connection shared by the Box provider: the deployment's key,
// bounded timeouts, and the commands a fresh machine runs.

import { InstaboxAuthError, InstaboxError, InstaboxQuotaError } from '@insforge/instabox-sdk'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'

import { killMachine, listMachines, machineState } from './instabox-machines'

/** The default template: a desktop the person can watch and take over. */
export const BOX_TEMPLATE = 'agent-browser'
/** Installing the CLI and the agents on a fresh machine. */
export const INSTALL_TIMEOUT_MS = 9 * 60_000
/** Ordering a machine, in the background: instabox may queue a create for minutes first. */
export const CREATE_TIMEOUT_MS = 10 * 60_000
/** Anything on a turn's path: an instabox outage must not stall a conversation for long. */
export const QUICK_TIMEOUT_MS = 30_000
/** The most one HTTP request to instabox may take; long operations poll within their own budget. */
export const REQUEST_TIMEOUT_MS = 15_000
/** The wait before the one retry of a call a dropped connection or an overloaded instabox failed. */
export const RETRY_AFTER_MS = 300

/** A failure the next try may not meet: a reset connection or a 502–504, never a timeout. */
export const transient = (error: unknown) => error instanceof InstaboxError && error.retryable

/** instabox refuses a call while the machine's last operation, a pause mostly, still runs. */
export const busy = (error: unknown) =>
  error instanceof InstaboxError && error.code === 'operation_conflict'

const PATHS = 'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"'

/**
 * Runs `lines` holding the machine's install lock. The shell holds it and closes it in all it
 * starts, so a process an install leaves running never keeps the next install waiting.
 */
export function oneInstallAtATime(
  lines: string[],
  lock = '"$HOME/.nuphos-install.lock"',
): string[] {
  return [`exec 9>${lock} && flock 9`, '{', ...lines, '} 9>&-']
}

/** The agents npm installs, by provider; Box updates install the latest of each. */
export const NPM_AGENT_PACKAGES = {
  'claude-code': '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  opencode: 'opencode-ai',
  pi: '@earendil-works/pi-coding-agent',
} as const

/**
 * Node 22 and the agents. The npm ones are always installed at their latest, so an update brings
 * new models with them; a registry that fails keeps the ones already there. grok updates itself.
 */
const AGENTS = [
  'if ! node -e "process.exit(+process.versions.node.split(\'.\')[0] >= 22 ? 0 : 1)" 2>/dev/null; then',
  '  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs',
  'fi',
  `{ npm config set prefix "$HOME/.npm-global" && npm i -g ${Object.values(NPM_AGENT_PACKAGES)
    .map((name) => `${name}@latest`)
    .join(
      ' ',
    )}; } || { command -v claude && command -v codex && command -v opencode && command -v pi; } >/dev/null`,
  'command -v grok >/dev/null || curl -fsSL https://x.ai/cli/install.sh | GROK_BIN_DIR="$HOME/.local/bin" bash',
]

/**
 * What the host needs before it starts: the agents (it looks for them once, at start) and the
 * newest CLI, whose host fetches the newest runtime. Both download, so they run side by side.
 * Idempotent, so an update runs it again. One at a time: a run whose request dropped may still
 * be going on the machine, and the next waits for it rather than installing beside it.
 */
export const BOX_INSTALL_COMMAND = installCommand(true)

/** The install, with or without the agents: an update of Nuphos alone leaves each agent CLI as it is. */
function installCommand(agents: boolean) {
  return [
    'set -e',
    ...oneInstallAtATime([
      PATHS,
      ...(agents ? [`( ${AGENTS.join('\n')}\n) & agents=$!`] : []),
      // Always the newest CLI, so the same step installs a Box and updates one.
      'curl -fsSL https://nuphos.ai/install | sh',
      // So `nuphos` also works in the Box\'s own terminal, not only in the commands run here.
      'grep -q .local/bin "$HOME/.profile" 2>/dev/null || echo \'export PATH="$HOME/.local/bin:$PATH"\' >> "$HOME/.profile"',
      ...(agents ? ['wait $agents'] : []),
    ]),
  ].join('\n')
}

/** Disk layout that takes effect from the next start, so it runs after the host is up. */
export const BOX_MOUNTS_COMMAND = [
  // From the next start /tmp and /var/tmp live on /data: neither memory (the default tmpfs) nor
  // the small root disk, which agents' scratch files fill within days.
  'sudo install -d -m 1777 /data/tmp /data/var-tmp',
  'grep -q " /tmp " /etc/fstab || echo "/data/tmp /tmp none bind,nofail,x-systemd.requires-mounts-for=/data 0 0" | sudo tee -a /etc/fstab >/dev/null',
  'grep -q " /var/tmp " /etc/fstab || echo "/data/var-tmp /var/tmp none bind,nofail,x-systemd.requires-mounts-for=/data 0 0" | sudo tee -a /etc/fstab >/dev/null',
  'sudo systemctl unmask --quiet tmp.mount || true',
  // Docker and containerd keep images, containers and volumes on /data too: built images otherwise
  // fill the root disk. Only while Docker holds nothing yet, since the bind would hide what it has.
  'sudo install -d -m 711 /data/docker /data/containerd',
  'grep -q " /var/lib/docker " /etc/fstab || [ -n "$(sudo docker images -q 2>/dev/null)$(sudo docker volume ls -q 2>/dev/null)" ] || printf "%s\\n" "/data/docker /var/lib/docker none bind,nofail,x-systemd.requires-mounts-for=/data,x-systemd.before=docker.service 0 0" "/data/containerd /var/lib/containerd none bind,nofail,x-systemd.requires-mounts-for=/data,x-systemd.before=containerd.service 0 0" | sudo tee -a /etc/fstab >/dev/null',
].join('\n')

/**
 * Frees a full /data without losing anything: only the caches the runtime shares between
 * conversations (session-home.mjs), which their tools refill on the next install or build, and
 * Docker's build cache. Never a workspace, a sign-in, an image or a volume.
 */
export const BOX_CLEAR_CACHES_COMMAND = [
  'rm -rf "$HOME/.cache/go-build" "$HOME/.bun/install/cache" "$HOME/.cache/pip" "$HOME/.cache/uv" "$HOME/.local/share/pnpm/store"',
  // Go writes its module cache read-only.
  'chmod -R u+w "$HOME/go/pkg/mod" 2>/dev/null; rm -rf "$HOME/go/pkg/mod"',
  'sudo docker builder prune -f >/dev/null 2>&1 || true',
].join('\n')

/**
 * Starts the host, which keeps the Box's own credential, as the systemd user service
 * `nuphos agent` installs on its first run, so it also starts again after a reboot.
 * A CLI from before the service runs the host itself, detached. Run with `background: true`.
 */
export const AGENT_COMMAND = `export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"; systemctl --user start nuphos-agent 2>/dev/null || pgrep -f "[h]ost.mjs" >/dev/null || exec setsid nuphos agent >> "$HOME/nuphos-agent.log" 2>&1 < /dev/null`

/** sha256 of each ~/AGENTS.md a Box image or instabox wrote; only these are emptied on update. */
export const IMAGE_AGENTS_SHA256 = [
  // The Nuphos Box image's notes.
  '280eb1f0d5a0830e1eb973b6da483f1f857796c9c11a4bcc87179f7804f3795b',
  // instabox's own, which it writes wherever ~/AGENTS.md is missing.
  '0553cda9f792bf91370755ed3db74481f082ba29449a0c7ec4d8af5c63311a30',
]

/**
 * Updates a Box in place: stops the host, installs the newest CLI (whose host fetches
 * its own bundle) and starts it again, even when the install failed. Session desktop
 * panels from before the browser launcher go, so each display writes the current one
 * (desktop-session.mjs). Run with `background: true`.
 */
export const BOX_UPDATE_COMMAND = updateCommand(BOX_INSTALL_COMMAND)

/** The same update of Nuphos alone (target `runtime`): every agent CLI stays as it is. */
export const BOX_RUNTIME_UPDATE_COMMAND = updateCommand(installCommand(false))

function updateCommand(install: string) {
  return [
    // Stopped, not killed: the service would start it again on the old CLI mid-install.
    'systemctl --user stop nuphos-agent 2>/dev/null',
    'pkill -f "[h]ost.mjs"; for i in $(seq 30); do pgrep -f "[h]ost.mjs" >/dev/null || break; sleep 1; done',
    'pkill -9 -f "[h]ost.mjs"',
    '(',
    install,
    BOX_MOUNTS_COMMAND,
    // Only panels from before the browser launcher; ones that have it are the user's.
    'grep -L web-browser.desktop "$HOME"/.nuphos/session-homes/*/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml | xargs -r rm -f',
    // The written AGENTS.md (sent agents to /data/workspace and MACHINE.md) is emptied, not
    // removed: instabox writes it again, links included, wherever it is missing. Only while it
    // is exactly what was written; an edit keeps it, and the agents' links stay as they are.
    `case "$(sha256sum "$HOME/AGENTS.md" 2>/dev/null | cut -d' ' -f1)" in ${IMAGE_AGENTS_SHA256.join('|')}) : > "$HOME/AGENTS.md" ;; esac`,
    ') >> "$HOME/nuphos-update.log" 2>&1',
    AGENT_COMMAND,
  ].join('\n')
}

export function connection(timeoutMs: number) {
  const box = config.box.instabox

  if (!box)
    throw new AppError(503, 'box_unavailable', 'Computers from Nuphos are off on this deployment')

  // One stalled poll must not hold a whole operation: each request gets its own short budget.
  return {
    ...box,
    requestTimeoutMs: Math.min(timeoutMs, REQUEST_TIMEOUT_MS),
    operationTimeoutMs: timeoutMs,
  }
}

/** Where a Box dials this backend from the internet: its public backend URL, else the deployment's. */
export function boxBackendUrl(): string | undefined {
  const url = config.agent.publicBackendUrl ?? config.auth.publicBaseUrl

  return /^https?:\/\/localhost(?::\d+)?$/u.test(url) ? undefined : url
}

/** The CLI and its runtime bundle come from the release, or from a mirror in development. */
export function downloadEnv(): Record<string, string> {
  return config.box.downloadUrl ? { NUPHOS_DOWNLOAD_URL: config.box.downloadUrl } : {}
}

export function requireBackendUrl(): string {
  const url = boxBackendUrl()

  if (!url)
    throw new AppError(
      503,
      'box_unavailable',
      'This deployment has no public URL for a computer from Nuphos to reach',
    )

  return url
}

export function boxesAvailable(): boolean {
  return config.box.instabox !== null && boxBackendUrl() !== undefined
}

/**
 * A failed instabox call, in words for whoever asked: what failed, never instabox's own
 * text, which can name the account and its owner. That text goes to the server log.
 */
export function unavailable(what: string, error: unknown): AppError {
  if (error instanceof AppError) return error
  if (busy(error))
    return new AppError(409, 'box_busy', 'The computer is still pausing. Try again in a minute.')
  logError('agent.box.instabox_failed', error, { what })

  return new AppError(503, 'box_unavailable', `${what}. Try again in a few minutes.`)
}

/**
 * Why instabox did not make a Box, in words for whoever asked. Its own text can name the
 * account and its owner, so it stays in the server log. The deployment's account is
 * Nuphos's to fix, so only a team's own account gets the 4xx that asks the team to act.
 */
export function orderRefused(error: unknown, ownAccount: boolean): AppError {
  if (error instanceof AppError) return error
  if (ownAccount && error instanceof InstaboxQuotaError)
    return new AppError(
      409,
      'instabox_quota_exceeded',
      'Your instabox account has reached its limit of computers. Delete one there or upgrade its plan, then try again.',
    )
  // instabox answers a setting the plan does not allow with a 403 too: not a key problem.
  if (ownAccount && error instanceof InstaboxError && error.code === 'spec_not_allowed')
    return new AppError(
      409,
      'instabox_plan_not_allowed',
      'Your instabox plan does not allow this computer. Upgrade the plan there, then try again.',
    )
  if (ownAccount && error instanceof InstaboxAuthError)
    return new AppError(
      409,
      'instabox_key_rejected',
      'Your instabox account no longer accepts its API key. A team administrator can replace the key under Settings → Connectors.',
    )

  return new AppError(
    503,
    'box_unavailable',
    'instabox could not make the computer. Try again in a few minutes.',
  )
}

/**
 * Deletes the machine a Box owns. A row that never got its machine id (the backend
 * went away between ordering the machine and recording it) may still own one: it is
 * found by the device id in its metadata. A failed kill throws, so the caller keeps
 * the row and nothing is orphaned silently.
 */
export async function killBoxMachine(
  conn: ReturnType<typeof connection>,
  sandboxId: string | undefined,
  deviceId: string,
): Promise<void> {
  const machines = sandboxId ? [{ sandboxId }] : await listMachines(conn, { deviceId })

  for (const machine of machines) await kill(machine.sandboxId, conn)
}

/**
 * Deletes a machine, treating one that is already gone as deleted. A machine still pausing
 * is deleted once the pause is over, which reading its state waits for.
 */
async function kill(
  sandboxId: string,
  conn: ReturnType<typeof connection>,
  wait = true,
): Promise<void> {
  try {
    await killMachine(conn, sandboxId)
  } catch (error) {
    if (error instanceof InstaboxError && error.status === 404) return
    if (!wait || !busy(error)) throw error
    // A machine gone meanwhile fails this read too; the next kill says so.
    await machineState(conn, sandboxId).catch(() => undefined)
    await kill(sandboxId, conn, false)
  }
}
