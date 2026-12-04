// Shard 1b of shards.ts on Playwright Test (#5893).
import { chain } from '../chain.ts'
import { shards } from '../shards.ts'

chain('1b', shards['1b']!)
