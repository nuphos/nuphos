// Updates a Codex whose npm global directory is not the one a bare `npm` installs into (#8098):
// the second Node/npm installation a Windows computer can have.
// Usage: node windows-npm-codex-update.ts <agent-cli-update module> <Codex's npm directory>
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [modulePath, prefix] = process.argv.slice(2)

if (!modulePath || !prefix) throw new Error('usage: windows-npm-codex-update.ts <module> <prefix>')
const { updateAgentCli } = (await import(pathToFileURL(path.resolve(modulePath)).href)) as {
  updateAgentCli: (provider: 'codex', env: NodeJS.ProcessEnv) => Promise<void>
}
const version = () => {
  const file = path.join(prefix, 'node_modules', '@openai', 'codex', 'package.json')

  return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version
}
const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
const before = version()

await updateAgentCli('codex', {
  ...process.env,
  [pathKey]: `${prefix};${process.env[pathKey] ?? ''}`,
})
const after = version()

console.log(`Codex in ${prefix}: ${before} -> ${after}`)
if (after === before) throw new Error('the update did not reach the Codex that is run')
