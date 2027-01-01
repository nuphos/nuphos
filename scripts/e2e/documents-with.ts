import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

/** How many documents of the whole database hold any of these words. */
export function documentsWith(mongoUri: string, database: string, words: string[]): number {
  const script = `
    import { MongoClient } from 'mongodb'
    const [uri, name, ...words] = process.argv.slice(1)
    const client = await new MongoClient(uri).connect()
    let found = 0
    let read = 0
    for (const { name: collection } of await client.db(name).listCollections().toArray())
      for await (const one of client.db(name).collection(collection).find()) {
        read++
        if (words.some((word) => JSON.stringify(one).includes(word))) found++
      }
    await client.close()
    if (read === 0) throw new Error('The database is empty')
    console.log(found)`

  return Number(
    execFileSync('bun', ['-e', script, mongoUri, database, ...words], {
      cwd: resolve(import.meta.dirname, '../../apps/backend'),
      timeout: 30_000,
    }).toString(),
  )
}
