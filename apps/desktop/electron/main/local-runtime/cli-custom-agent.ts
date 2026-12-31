// A Custom ACP on a computer that runs `nuphos agent`, a Box too. There is no app to set one up in,
// so its owner adds it from another device, once `nuphos agent --allow-custom-acp on` allowed it.

import { watchFile } from 'node:fs'

import { remoteAgentSwitch, remoteCustomAgent } from './custom-agent-request.ts'

import type { LocalRuntimeController } from './controller.ts'

export function cliCustomAgent(
  dataDir: string,
  controller: () => LocalRuntimeController,
  changed: () => void,
) {
  // Another process sets the switch, so its file says when.
  watchFile(remoteAgentSwitch(dataDir), { interval: 2_000, persistent: false }, changed)

  return remoteCustomAgent(
    () => dataDir,
    controller,
    {
      added: () =>
        console.log(
          `${new Date().toLocaleTimeString()} A Custom ACP was added to this computer from another device.`,
        ),
    },
    () => dataDir,
  )
}
