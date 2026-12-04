// Shard 2 of shards.ts on Playwright Test (#5893).
import { chain } from '../chain.ts'
import { shards } from '../shards.ts'

chain('2', shards['2']!)
