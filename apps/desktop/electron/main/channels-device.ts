import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { shell } from 'electron'

import * as atlas from '../atlas'
import { downloadTo, resolveDownloads, uploadFiles } from '../fileTransfer'
import { localTerminals } from '../local-terminal'

import { owner } from './channels-local-terminal.ts'
import { getDeviceIdentity, listDeviceAudit, updateDeviceLabel } from './device-controller.ts'
import { pickPaths } from './dialogs'
import { transferLinkedFile } from './linked-file-transfer.ts'
import { readThisComputerFile, resolveThisComputerFile } from './linked-file.ts'
import { installAgentCli } from './local-runtime/agent-cli-install.ts'
import { latestAgentCliVersions, updateAgentCli } from './local-runtime/agent-cli-update.ts'
import { refreshRunningModels } from './local-runtime/agent-models.ts'
import { findInstalledAgents } from './local-runtime/installed-scan.ts'
import {
  cancelLocalClaudeLogin,
  cancelLocalCodexLogin,
  getLocalRuntimeState,
  locateAgent,
  openLocalRuntimeWorkspace,
  refreshLocalRuntime,
  adoptLocalAgent,
  antigravityLogin,
  startLocalClaudeLogin,
  startLocalCodexLogin,
  submitLocalClaudeLoginCode,
  applyLocalApiKey,
  remoteAgent,
  setLocalCustomAgent,
  setLocalCustomProvider,
  checkLocalCustomProvider,
  userEnv,
} from './local-runtime/index.ts'
import { setSleepPreferences } from './local-runtime/sleep-prevention-electron.ts'

import type { LocalAgentProvider } from './local-runtime/agent-cli.ts'
import type { IpcMainInvokeEvent } from 'electron'

async function copyAgentFile(...args: [string, string, string, string]) {
  const copy = await atlas.transferRuntimeFile(...args)
  const target = join(await mkdtemp(join(tmpdir(), 'nuphos-html-')), basename(copy.fileName))

  await downloadTo(copy.url, target)

  return target
}

// The file the scenario "picks" in place of the open dialog.
const E2E_PICK_FILE = process.env.NUPHOS_E2E_PICK_FILE

export const deviceChannels = {
  'device:getIdentity': () => getDeviceIdentity(),
  'device:setLabel': (_e: unknown, label: string) => updateDeviceLabel(label),
  'device:listAudit': (_e: unknown, before?: string) => listDeviceAudit(before),
  'localRuntime:startCodexLogin': () => startLocalCodexLogin(),
  'localRuntime:cancelCodexLogin': () => cancelLocalCodexLogin(),
  'localRuntime:submitClaudeLoginCode': (_e: unknown, code: unknown) =>
    submitLocalClaudeLoginCode(code),
  'localRuntime:startClaudeLogin': () => startLocalClaudeLogin(),
  'localRuntime:cancelClaudeLogin': () => cancelLocalClaudeLogin(),
  'localRuntime:applyApiKey': (_e: unknown, provider: unknown, key: unknown) =>
    applyLocalApiKey(provider, key),
  'localRuntime:setCustomProvider': (
    _e: unknown,
    provider: unknown,
    value: unknown,
    instanceId?: unknown,
  ) => setLocalCustomProvider(provider, value, instanceId),
  'localRuntime:setCustomAgent': (event: IpcMainInvokeEvent, value: unknown) => {
    owner(event)

    return setLocalCustomAgent(value)
  },
  'localRuntime:allowRemoteCustomAgent': (event: IpcMainInvokeEvent, allowed: unknown) => {
    owner(event)
    remoteAgent.allow(allowed === true)
  },
  'localRuntime:checkCustomProvider': (
    _e: unknown,
    provider: unknown,
    value: unknown,
    instanceId?: unknown,
  ) => checkLocalCustomProvider(provider, value, instanceId),
  'localRuntime:setSleepPreferences': (_e: unknown, value: unknown) => setSleepPreferences(value),
  'localRuntime:getState': () => getLocalRuntimeState(),
  'atlas:readLinkedFile': async (_e: unknown, ...args: [string, string, string, string]) => {
    const local = await readThisComputerFile(args[3], getLocalRuntimeState().workspace)

    return local
      ? { ...local, origin: 'this-computer' as const }
      : { ...(await atlas.readRuntimeFile(...args)), origin: 'agent' as const }
  },
  'atlas:transferLinkedFile': (_e: unknown, ...args: [string, string, string, string, number?]) =>
    transferLinkedFile(args, getLocalRuntimeState().workspace, {
      uploadFiles,
      resolveDownloads,
      transferRuntimeFile: atlas.transferRuntimeFile,
    }),
  // An HTML file opens from where Files read it: in place on this computer, so
  // the files next to it load too, or else as a single-file copy of the agent's.
  'atlas:openHtmlFile': async (
    _e: unknown,
    local: boolean,
    ...args: [string, string, string, string]
  ) => {
    if (!/\.html?$/i.test(args[3])) throw new Error('Only HTML files open in the browser.')
    const target = local
      ? await resolveThisComputerFile(args[3], getLocalRuntimeState().workspace)
      : await copyAgentFile(...args)

    if (!target) throw new Error('The file is no longer on this computer.')
    await shell.openExternal(pathToFileURL(target).href)
  },
  'localRuntime:refresh': () => refreshLocalRuntime(),
  'localRuntime:antigravityLoginTerminal': async (_e: unknown, id: string, instanceId?: string) =>
    localTerminals.prepare(id, await antigravityLogin(instanceId)),
  'localRuntime:adopt': (_e: unknown, provider: unknown) => adoptLocalAgent(provider),
  // Read-only: which runtimes are on this computer, even where detection is off.
  'localRuntime:findInstalled': async () => findInstalledAgents(await userEnv()),
  // The person picks a CLI the scan could not find; it is kept once it runs.
  'localRuntime:locateAgent': async (e: IpcMainInvokeEvent, provider: LocalAgentProvider) => {
    const [file] = E2E_PICK_FILE ? [E2E_PICK_FILE] : await pickPaths(e, ['openFile'])

    if (!file) return false
    await locateAgent(provider, file)
    await refreshLocalRuntime()

    return true
  },
  // An opened model picker: true when a running agent's list changed.
  'localRuntime:refreshModels': (_event: unknown, pickerOpened?: boolean) =>
    refreshRunningModels(pickerOpened === true),
  // Running agents keep their version; the next one started picks up the update.
  'localRuntime:updateAgent': async (_e: unknown, provider: LocalAgentProvider) => {
    await updateAgentCli(provider, await userEnv())

    return refreshLocalRuntime()
  },
  'localRuntime:installAgent': async (_e: unknown, provider: LocalAgentProvider) => {
    await installAgentCli(provider, await userEnv())

    return refreshLocalRuntime()
  },
  'localRuntime:latestAgentVersions': () => latestAgentCliVersions(),
  'localRuntime:openWorkspace': () => openLocalRuntimeWorkspace(),
}
