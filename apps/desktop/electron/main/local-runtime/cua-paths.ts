// Free of npm imports: scripts/windows-cua-call.ts loads these before CI installs dependencies.
import path from 'node:path'

export const CUA_PLUGIN_CACHE = path.join(
  'plugins',
  'cache',
  'openai-bundled',
  'unified-computer-use',
)
export const CUA_CLIENT = path.join(
  'computer-use',
  'Codex Computer Use.app',
  'Contents',
  'SharedSupport',
  'SkyComputerUseClient.app',
  'Contents',
  'MacOS',
  'SkyComputerUseClient',
)
