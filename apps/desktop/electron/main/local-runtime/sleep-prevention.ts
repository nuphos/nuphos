export type SleepPreferences = {
  mode: 'off' | 'tasks' | 'host'
  onlyOnAC: boolean
}
export type SleepState = SleepPreferences & {
  supported: boolean
  active: boolean
  reason: 'unsupported' | 'off' | 'battery' | 'signed-out' | 'idle' | 'active'
}

export const DEFAULT_SLEEP_PREFERENCES: SleepPreferences = { mode: 'off', onlyOnAC: true }

export function parseSleepPreferences(value: unknown): SleepPreferences {
  if (!value || typeof value !== 'object') throw new Error('Invalid sleep preferences')
  const { mode, onlyOnAC } = value as Record<string, unknown>

  if (
    typeof mode !== 'string' ||
    !['off', 'tasks', 'host'].includes(mode) ||
    typeof onlyOnAC !== 'boolean'
  )
    throw new Error('Invalid sleep preferences')

  return { mode: mode as SleepPreferences['mode'], onlyOnAC }
}

/** One assertion for all agents; state changes never create duplicate blockers. */
type SleepDeps = {
  supported: boolean
  onBattery: () => boolean
  signedIn: () => boolean
  busy: () => boolean
  start: () => number
  stop: (id: number) => void
}

export class SleepPrevention {
  private id: number | undefined
  private preferences = { ...DEFAULT_SLEEP_PREFERENCES }
  private stopped = false
  private readonly deps: SleepDeps
  constructor(deps: SleepDeps) {
    this.deps = deps
  }

  configure(preferences: SleepPreferences): void {
    this.preferences = parseSleepPreferences(preferences)
  }

  state(): SleepState {
    const p = this.preferences
    const reason = this.reason()

    if (reason === 'active' && this.id === undefined) this.id = this.deps.start()
    if (reason !== 'active' && this.id !== undefined) {
      this.deps.stop(this.id)
      this.id = undefined
    }

    return { ...p, supported: this.deps.supported, active: this.id !== undefined, reason }
  }

  private reason(): SleepState['reason'] {
    if (!this.deps.supported) return 'unsupported'
    if (this.stopped || this.preferences.mode === 'off') return 'off'
    if (!this.deps.signedIn()) return 'signed-out'
    if (this.preferences.onlyOnAC && this.deps.onBattery()) return 'battery'
    if (this.preferences.mode === 'tasks' && !this.deps.busy()) return 'idle'

    return 'active'
  }

  dispose(): void {
    this.stopped = true
    this.state()
  }
}

const TASK_STREAMS = new Set(['exec', 'upload', 'download', 'terminal', 'cua'])

/**
 * A task runs while a tool stream is open or an agent is in a turn; an idle transport or control
 * socket is neither. The turn is asked of the agents (`refresh`), never read off the tunnel's
 * traffic: a turn outlives the stream that started it, and a reconnect resumes it with no prompt
 * in sight (#5543).
 */
export class RuntimeTaskActivity {
  private readonly streams = new Map<string, string>()
  private turn = false
  private readonly changed?: () => void
  /** Whether an agent here is in a turn; the tunnel that reaches the agents sets it. */
  inTurn: () => Promise<boolean> = () => Promise.resolve(false)
  constructor(changed?: () => void) {
    this.changed = changed
  }

  busy(): boolean {
    return this.turn || [...this.streams.values()].some((purpose) => TASK_STREAMS.has(purpose))
  }

  /** Asks the agents again; `busy` keeps the answer until the next ask. */
  async refresh(): Promise<boolean> {
    const turn = await this.inTurn().catch(() => false)

    this.update(() => {
      this.turn = turn
    })

    return this.busy()
  }

  open(id: string, purpose: string): void {
    this.update(() => this.streams.set(id, purpose))
  }

  close(id: string): void {
    this.update(() => this.streams.delete(id))
  }

  clear(): void {
    this.update(() => {
      this.streams.clear()
    })
  }

  private update(change: () => void): void {
    const wasBusy = this.busy()

    change()
    if (wasBusy !== this.busy()) this.changed?.()
  }
}
