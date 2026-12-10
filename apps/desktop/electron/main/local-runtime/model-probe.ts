import { spawn } from 'node:child_process'

import { claudeRelayEnv } from './claude-settings-auth.ts'
import { agentEnv } from './config.ts'
import { customProviderLaunch } from './custom-provider.ts'
import { adapterRpc, endTree } from './model-probe-rpc.ts'

import type { LocalRuntimeBundle } from './config.ts'
import type { ProbeModelsRun } from './controller-types.ts'
import type { KeyStore } from './custom-provider.ts'

export type ModelControls = {
  effort: { value: string; name: string; description?: string }[]
  /** Off and each speed the adapter offers; empty when it has none. */
  fast: { value: string; name: string; description?: string }[]
  defaultFast?: string
  defaultEffort?: string
}

/**
 * What the adapter offers before any conversation, reported so teams can pick up front.
 * A runtime may offer controls without a model list (Grok Build reports its effort and
 * no model picker), so the models are empty there rather than the whole read failing.
 */
export type LocalModelCatalog = {
  models: { id: string; name: string; description?: string }[]
  /** The model the controls were read for; empty when none was listed. */
  defaultModel: string
  controls: Record<string, ModelControls>
  /** Controls but no model list: `controls` holds one entry and a pick starts the session. */
  controlsOnly?: true
  failed?: true // The read failed, so this emptiness is not a list still on its way.
}

type ConfigOption = {
  id?: unknown
  category?: unknown
  currentValue?: unknown
  options?: { value?: unknown; name?: unknown; description?: unknown }[]
}

const PROBE_TIMEOUT_MS = 30_000

/** The `controls` key of a catalog with no model: no model names the session it applies to. */
export const CONTROLS_ONLY_KEY = 'default'

function findOption(options: ConfigOption[], kind: 'model' | 'effort' | 'fast') {
  return options.find((option) => {
    if (kind === 'model') return option.category === 'model' || option.id === 'model'
    if (kind === 'effort')
      return (
        option.category === 'thought_level' ||
        ['reasoning_effort', 'effort', 'thinking'].includes(String(option.id))
      )

    return ['fast-mode', 'fast_mode', 'fast'].includes(String(option.id))
  })
}

function choices(option: ConfigOption | undefined) {
  return (option?.options ?? []).flatMap((choice) =>
    typeof choice.value === 'string' && typeof choice.name === 'string'
      ? [
          {
            value: choice.value,
            name: choice.name,
            ...(typeof choice.description === 'string' ? { description: choice.description } : {}),
          },
        ]
      : [],
  )
}

export function modelChoices(model: ConfigOption | undefined) {
  const advertised = choices(model)
  const inherited = advertised.find((option) => option.value === 'default')
  const resolved = advertised.find(
    (option) =>
      option.value !== 'default' &&
      (option.name === inherited?.description || option.value === inherited?.description),
  )
  const defaultModel =
    model?.currentValue === 'default' && resolved ? resolved.value : model?.currentValue
  const models = advertised
    .filter((option) => option.value !== 'default' || !resolved)
    .map(({ value, name, description }) => ({
      id: value,
      name: value === 'default' && inherited?.description ? inherited.description : name,
      ...(description ? { description } : {}),
    }))

  return { models, defaultModel }
}

export function controlsOf(options: ConfigOption[]): ModelControls {
  const effort = findOption(options, 'effort')
  const fast = findOption(options, 'fast')
  const speeds = choices(fast)

  return {
    ...(typeof effort?.currentValue === 'string' ? { defaultEffort: effort.currentValue } : {}),
    effort: choices(effort),
    fast: speeds.some((choice) => choice.value === 'off') ? speeds : [],
    ...(typeof fast?.currentValue === 'string' ? { defaultFast: fast.currentValue } : {}),
  }
}

const isBare = (controls: ModelControls) => !controls.effort.length && !controls.fast.length

/**
 * Two models read and neither offers a control: the runtime has none per model.
 * A custom provider's ids are never cut short, since setting each finds the ones refused.
 */
function noModelControls(controls: Record<string, ModelControls>, custom?: string[]) {
  const read = Object.values(controls)

  if (custom?.length) return false

  return read.length > 1 && read.every(isBare)
}

/** The models but those refused: tried without controls. One not tried yet is kept. */
function kept(
  models: LocalModelCatalog['models'],
  tried: number,
  controls: Record<string, ModelControls>,
) {
  return models.filter(({ id }, index) => index >= tried || controls[id])
}

/** A runtime's settings when it lists no models, or null when it offers no choices. */
function settingsOnlyCatalog(configOptions: ConfigOption[]): LocalModelCatalog | null {
  const controls = controlsOf(configOptions)

  // Choices only: an empty level is nothing to pick, so it would open an empty popover.
  if (isBare(controls)) return null

  return {
    models: [],
    defaultModel: '',
    controls: { [CONTROLS_ONLY_KEY]: controls },
    controlsOnly: true,
  }
}

/**
 * Opens one disposable session on the adapter, never prompts it, and reads the
 * models and per-model controls it advertises.
 */
export function probeLocalModels(options: {
  nodeExecPath: string
  adapter: string
  cwd: string
  env: Record<string, string>
  /** A custom provider's key, which reaches the adapter only in its environment. */
  secretEnv?: Record<string, string>
  /** A custom provider's own model ids, offered instead of the adapter's list. */
  models?: string[]
  timeoutMs?: number
}): Promise<LocalModelCatalog> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.nodeExecPath, [options.adapter], {
      cwd: options.cwd,
      env: { ...options.env, ...options.secretEnv },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      // Its own process group on POSIX, so endTree reaches the agent the adapter starts.
      detached: process.platform !== 'win32',
    })
    let settled = false
    // Once listed, a long list (Hermes on OpenCode Go offers ~60, a set taking most of a
    // second each) is reported when time runs out, those not yet read without controls.
    let listed: (() => LocalModelCatalog) | undefined
    const timer = setTimeout(() => {
      finish(listed ? null : new Error('Model discovery timed out'), listed?.())
    }, options.timeoutMs ?? PROBE_TIMEOUT_MS)
    // Every way the adapter can go away ends this probe, never the app.
    const rpc = adapterRpc(child, (error) => finish(error))
    const call = rpc.call
    const finish = (error: Error | null, catalog?: LocalModelCatalog) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      rpc.stop(error ?? new Error('Model discovery finished'))
      endTree(child)
      if (error) reject(error)
      else if (catalog) resolve(catalog)
    }

    void (async () => {
      await call('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'nuphos-model-discovery', version: '1' },
      })
      const session = await call('session/new', { cwd: options.cwd, mcpServers: [] })
      const sessionId = String(session.sessionId)
      let configOptions = (session.configOptions ?? []) as ConfigOption[]
      const model = findOption(configOptions, 'model')
      const advertised = modelChoices(model)
      // Each id is still tried below, so one the adapter refuses is left out.
      const { models, defaultModel } = options.models?.length
        ? {
            models: options.models.map((id) => ({ id, name: id })),
            defaultModel: options.models[0],
          }
        : advertised

      if (!model || typeof model.currentValue !== 'string' || models.length === 0) {
        // Grok Build offers effort and no model: report that, or fail as before if it offers none.
        const only = settingsOnlyCatalog(configOptions)

        if (only) finish(null, only)
        else finish(new Error('The runtime did not advertise any models'))

        return
      }
      const set = (value: unknown) =>
        call('session/set_config_option', { sessionId, configId: model.id, value })
      const controls: Record<string, ModelControls> = {
        [defaultModel as string]: controlsOf(configOptions),
      }
      let tried = 0

      listed = () => ({
        models: kept(models, tried, controls),
        defaultModel: defaultModel as string,
        controls,
      })
      for (const { id } of models) {
        // Cursor names each model's settings in its id and has no control to read, and a
        // set costs it half a second: across its ~50 models, longer than the probe may take.
        // So once two models show no control, the rest are listed as advertised.
        if (noModelControls(controls, options.models)) break

        // Claude validates full model ids with a network call that can fail
        // once; try again before reporting the model without its controls.
        for (let attempt = 0; attempt < 2 && !controls[id]; attempt++) {
          try {
            const updated = await set(id)

            configOptions = (updated.configOptions ?? configOptions) as ConfigOption[]
            controls[id] = controlsOf(configOptions)
          } catch {
            // Still rejected after a retry: leave it out. A pick made before the
            // first reply is applied at session creation, where a rejected model
            // would fail the conversation's first message.
          }
        }
        tried++
      }
      // Cursor keeps the last model set as its CLI default, so put the user's back.
      if (Object.keys(controls).length > 1) await set(model.currentValue).catch(() => undefined)
      finish(null, listed())
    })().catch((error: unknown) => {
      finish(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

/** `probeModels` for a host that stages `bundle`: the adapter runs as it would under openab. */
/** `keys` holds the custom providers' keys, whose models the probe then offers. */
export function bundledModelProbe(bundle: () => LocalRuntimeBundle | null, keys?: KeyStore) {
  return async ({ provider, workspace, env, cliPath, agentHome }: ProbeModelsRun) => {
    const staged = bundle()
    const adapter = staged?.adapters[provider]

    if (!staged || !adapter) throw new Error('The local runtime is not bundled')
    const custom = keys && (await customProviderLaunch(keys, provider, agentHome, { cliPath, env }))
    const relay = !custom && provider === 'claude-code' ? claudeRelayEnv(env) : undefined

    return probeLocalModels({
      nodeExecPath: process.execPath,
      adapter: adapter.entry,
      cwd: workspace,
      env: agentEnv({
        provider,
        bundle: staged,
        adapter,
        nodeExecPath: process.execPath,
        cliPath,
        agentHome,
        workspace,
        openabHome: workspace,
        port: 0,
        authKey: '',
        env,
      }),
      ...(custom ? { secretEnv: custom.env, models: custom.models } : {}),
      ...(relay ? { secretEnv: relay } : {}),
    })
  }
}
