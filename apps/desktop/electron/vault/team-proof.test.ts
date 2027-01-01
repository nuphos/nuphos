// The values every client computes alike. iOS, Android and the CLI check the same ones.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { acceptedOf, confirmOf, confirms, continues, holderOf, linkOf } from './team-proof.ts'

const TEAM = '64b000000000000000000001'
const key = (n: number) => Buffer.alloc(32, n)
const keys = (...ns: number[]) => new Map(ns.map((n, i) => [i + 1, key(n)]))
const device = Buffer.alloc(32, 0xd0)

test('the values are fixed', () => {
  assert.deepEqual(
    {
      link: linkOf(keys(1, 2, 3), TEAM),
      first: linkOf(keys(1), TEAM),
      holder: holderOf(keys(1, 2, 3), TEAM, device),
      confirm: confirmOf(keys(1, 2, 3), TEAM, device, Buffer.from('0102030405', 'hex')),
    },
    {
      link: '54dh4apB7qqAxL5J8arKZbwfZmgWqYshHo0xo/ijZ74=',
      first: 'dpgI1NAi6a+8b9EXma4p9qi9Xggm9XvIIOVr0Y1c3IA=',
      holder: '+d138FV5cm1gd8M4OYoFirDKVH5Ujj0hlG9Es36rmO4=',
      confirm: 'cZx4lyQ2SRdIddNlw8hzZlReYNAlT+QC7tAEGA6nW1Y=',
    },
  )
})

test('a device goes on from the version it accepted', () => {
  const now = keys(1, 2, 3)
  const ok = (set: Map<number, Buffer>, from = keys(1, 2), link = linkOf(set, TEAM)) =>
    continues(set, TEAM, link, acceptedOf(from))

  assert.equal(ok(now), true)
  assert.equal(ok(now, now), true)
  assert.equal(ok(keys(1, 9, 3)), false)
  assert.equal(ok(keys(1)), false)
  assert.equal(ok(now, keys(1, 2), linkOf(keys(9, 2, 3), TEAM)), false)
  assert.equal(ok(now, keys(1, 2), linkOf(keys(1, 2), TEAM)), false)
  assert.equal(continues(now, 'another team', linkOf(now, TEAM), acceptedOf(now)), false)
})

test('an approval counts for the code that was shown, also after later versions', () => {
  const secret = Buffer.from('0102030405', 'hex')
  const now = keys(1, 2, 3)
  const link = linkOf(now, TEAM)
  const confirm = { version: 2, proof: confirmOf(keys(1, 2), TEAM, device, secret) }
  const ok = (own = { publicKey: device, secret }, answer = confirm, set = now, by = link) =>
    confirms(set, TEAM, by, own, answer)

  assert.equal(ok(), true)
  assert.equal(ok({ publicKey: device, secret: Buffer.alloc(5) }), false)
  assert.equal(ok({ publicKey: key(1), secret }), false)
  assert.equal(ok(undefined, { ...confirm, version: 3 }), false)
  assert.equal(ok(undefined, { ...confirm, version: 4 }), false)
  assert.equal(ok(undefined, undefined, keys(1, 2, 4)), false)
})

test('a missing version is refused', () => {
  assert.throws(() => linkOf(new Map([[2, key(2)]]), TEAM))
  assert.throws(() => linkOf(new Map(), TEAM))
})
