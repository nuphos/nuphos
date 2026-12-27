import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { documentedRoutes, openapiOrder } from '../src/routes/registry/openapi'
import { buildOpenApi } from '../src/routes/registry/openapi-document'

const checkOnly = process.argv.includes('--check')
const openApiPath = fileURLToPath(new URL('../src/generated/api/openapi.json', import.meta.url))

async function writeGenerated(path: string, value: unknown) {
  const next = `${JSON.stringify(value, null, 2)}\n`

  if (checkOnly) {
    const current = await readFile(path, 'utf8').catch(() => null)

    if (current !== next) {
      throw new Error(`${path} is stale. Run: bun run generate:api`)
    }

    return
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, next)
}

await writeGenerated(openApiPath, buildOpenApi(documentedRoutes, openapiOrder))

if (!checkOnly) {
  console.log(`Generated ${openApiPath}`)
}
