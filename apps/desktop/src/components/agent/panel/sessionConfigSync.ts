import { parseAtlasError } from '../../../api/errors.ts'
import { t } from '../../../i18n/index.ts'

import type { SessionConfigSelection, SessionConfigState } from '../../../api/session-config-types'

type Transport = {
  read: () => Promise<SessionConfigState>
  write: (selection: SessionConfigSelection) => Promise<SessionConfigState>
}
export type ConfigSnapshot = {
  queued?: SessionConfigSelection[]
  data?: SessionConfigState
  loading: boolean
  slow: boolean
  saving: boolean
  error?: string
  /** Why the last change was refused: held until the next pick or a dismissal. */
  writeError?: string
}
const INITIAL: ConfigSnapshot = { loading: true, slow: false, saving: false }

/** One request at a time, independent of menu/focus changes. Never invent model values. */
export class SessionConfigSync {
  private snapshot: ConfigSnapshot = INITIAL
  private listeners = new Set<() => void>()
  private streaming = false
  private active = false
  private version = 0
  private pending = false
  private failures = 0
  private poll?: ReturnType<typeof setTimeout>
  private slowTimer?: ReturnType<typeof setTimeout>

  private transport: Transport
  private heldKey?: string
  private storage: () => Storage

  /** `heldKey` keeps a pick held during a reply across a restart (#5623). */
  constructor(transport: Transport, heldKey?: string, storage: () => Storage = () => localStorage) {
    this.transport = transport
    this.heldKey = heldKey
    this.storage = storage
    if (heldKey)
      try {
        const queued = JSON.parse(storage().getItem(heldKey) ?? 'null') as
          SessionConfigSelection[] | null

        if (Array.isArray(queued) && queued.length) this.snapshot = { ...INITIAL, queued }
      } catch {
        /* Storage is optional. */
      }
  }

  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)

    return () => this.listeners.delete(listener)
  }

  private publish(patch: Partial<ConfigSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    if (this.heldKey && 'queued' in patch)
      try {
        if (patch.queued) this.storage().setItem(this.heldKey, JSON.stringify(patch.queued))
        else this.storage().removeItem(this.heldKey)
      } catch {
        /* Storage is optional. */
      }
    for (const listener of this.listeners) listener()
  }

  start() {
    this.active = true
    void this.refresh()

    return () => {
      this.active = false
      ++this.version
      this.pending = false
      clearTimeout(this.poll)
      clearTimeout(this.slowTimer)
    }
  }

  private schedule() {
    clearTimeout(this.poll)
    // Listed choices change only when someone picks one, and a pick, a reply
    // ending, the menu opening and the window regaining focus all refresh;
    // polling would only re-run the runtime's model probe. Keep polling until
    // the session is idle and has listed some, or a failed read has recovered.
    const { data, error } = this.snapshot
    const settled =
      !error && (data?.status === 'ready' || data?.status === 'dormant') && data.options.length

    if (this.active && !settled)
      this.poll = setTimeout(
        () => void this.refresh(),
        Math.min(10_000 * 2 ** this.failures, 60_000),
      )
  }

  async refresh() {
    if (!this.active || this.pending || this.snapshot.saving) return
    clearTimeout(this.poll)
    this.pending = true
    const version = ++this.version

    // Background reads keep the last acknowledgement visible and selectable: a
    // write supersedes them, so only a first read can be slow.
    this.publish({ loading: !this.snapshot.data && !this.snapshot.error, slow: false })
    if (!this.snapshot.data)
      this.slowTimer = setTimeout(() => {
        if (this.active && version === this.version) this.publish({ slow: true })
      }, 2_000)
    try {
      // The backend already falls back to the session's last confirmed options;
      // an empty list means this session has none, e.g. after moving agents.
      const data = await bounded(this.transport.read(), 15_000)

      if (!this.active || version !== this.version) return
      this.failures = 0
      this.publish({ data, loading: false, slow: false, error: undefined })
    } catch {
      if (!this.active || version !== this.version) return
      ++this.failures
      this.publish({
        loading: false,
        slow: false,
        error: t('Could not connect to the runtime. Reconnecting automatically.'),
      })
    } finally {
      if (this.active && version === this.version) {
        this.pending = false
        clearTimeout(this.slowTimer)
        this.schedule()
        this.applyQueued()
      }
    }
  }

  setStreaming(streaming: boolean) {
    this.streaming = streaming
    if (!streaming) void this.refresh()
  }

  /** Drop a refused change's reason, e.g. once the picker that showed it closes. */
  dismissWriteError() {
    if (this.snapshot.writeError !== undefined) this.publish({ writeError: undefined })
  }

  private applyQueued() {
    if (
      !this.snapshot.queued ||
      this.streaming ||
      this.snapshot.saving ||
      this.snapshot.error ||
      !['ready', 'dormant'].includes(this.snapshot.data?.status ?? '')
    )
      return
    // A pick made for another agent, e.g. before the Task moved, is only kept if this one offers it.
    const queued = this.snapshot.queued.filter((selection) =>
      this.snapshot.data?.options.some(
        (option) =>
          option.id === selection.configId &&
          option.options.some((choice) => choice.value === selection.value),
      ),
    )

    if (!queued.length) {
      this.publish({ queued: undefined })

      return
    }
    const modelId = this.snapshot.data?.options.find((option) => option.kind === 'model')?.id
    const next = queued.find((selection) => selection.configId === modelId) ?? queued[0]
    const remaining = queued.filter((selection) => selection !== next)

    this.publish({ queued: remaining.length ? remaining : undefined })
    void this.select(next)
  }

  async select(selection: SessionConfigSelection) {
    if (this.active && (this.streaming || this.snapshot.data?.status === 'busy')) {
      this.publish({
        queued: [
          ...(this.snapshot.queued ?? []).filter(
            (pending) => pending.configId !== selection.configId,
          ),
          selection,
        ],
        writeError: undefined,
      })

      return
    }
    if (
      !this.active ||
      this.snapshot.saving ||
      (this.snapshot.data?.status !== 'ready' && this.snapshot.data?.status !== 'dormant')
    )
      return
    const version = ++this.version
    const confirmed = this.snapshot.data

    clearTimeout(this.poll)
    clearTimeout(this.slowTimer)
    this.pending = false
    // A fresh pick retires the last refusal's reason alongside the connection note.
    // An effort level shows while it is saved; a failed write puts back what was confirmed.
    this.publish({
      data: withEffortPicks(confirmed, { [selection.configId]: selection.value }),
      saving: true,
      slow: false,
      error: undefined,
      writeError: undefined,
    })
    try {
      const data = await bounded(this.transport.write(selection), 40_000)

      if (this.active && version === this.version) this.publish({ data, loading: false })
    } catch (error) {
      if (this.active && version === this.version)
        this.publish({ data: confirmed, queued: undefined, writeError: writeFailure(error) })
    } finally {
      if (this.active && version === this.version) {
        this.publish({ saving: false })
        // Read back what the runtime holds, e.g. after a failed or lost acknowledgement.
        void this.refresh()
      }
    }
  }
}

/** `data` with each effort level picked here, by option id, as current where the runtime offers it. */
export function withEffortPicks(
  data: SessionConfigState,
  picks: Partial<Record<string, string>>,
): SessionConfigState {
  return {
    ...data,
    options: data.options.map((option) => {
      const picked = picks[option.id]

      return picked !== undefined &&
        option.kind === 'effort' &&
        option.options.some((choice) => choice.value === picked)
        ? { ...option, currentValue: picked }
        : option
    }),
  }
}

function bounded<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>

  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Runtime request timed out')), timeoutMs)
    }),
  ]).finally(() => clearTimeout(timer))
}

/**
 * What a refused change reports: the reason the backend authored, else the
 * generic line. A transport failure — a timeout, a dropped connection — carries
 * no code and reads as IPC noise, so it keeps the generic text. The same gate
 * `decideErrorToast` applies before a toast shows a failure. A runtime that
 * turned the pick down gets the next step in the reader's language.
 */
function writeFailure(error: unknown): string {
  const parsed = parseAtlasError(error)

  if (parsed.code === undefined)
    return t('The change was not confirmed. Checking the current settings.')
  if (parsed.code === 'runtime_config_rejected')
    return t(
      'The runtime did not accept this model setting. Check its model provider or start a new chat.',
    )

  return parsed.message
}
