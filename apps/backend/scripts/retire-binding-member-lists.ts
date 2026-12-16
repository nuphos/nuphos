#!/usr/bin/env bun
// One-off for #7212: sharing a connection is reduced to private and team (`['*']`).
// Run it after the backend that stops PUT /access from saving member lists ships;
// running it again later only touches lists saved since. A list naming anyone
// besides its owner, or several members without an owner, becomes team, which the
// maintainers chose over a notice period. A one-member list with no owner records
// that member as `ownerUserId`, since the simplified checks read only the owner.
// A change to team also stamps `updatedAt` and `updatedBy` (MIGRATION_EDITOR), so
// the access view shows when the reach widened; the owner change leaves them.
//
// Every change prints the binding's owner and listed members with the access
// before and after, so the dry run doubles as the list of people to tell. The old
// list is kept in `access.retiredMemberList` and `--rollback` puts it back. Dry
// run unless --apply; a write lands only while the access is still the one read.
// Database connections keep their own member lists and are only reported here.

import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '../src/lib/db'
import { databaseConnections, teamByosBindings } from '../src/models'

import type { BindingAccess } from '../src/models'

/** The member list a binding had before this migration, kept for `--rollback`. */
export type RetiredMemberList = {
  memberAllowList: string[]
  ownerUserId: string | null
  updatedAt: Date
  updatedBy: string
  retiredAt: Date
}

/** `updatedBy` on access this migration widened to team; it is not a team member. */
export const MIGRATION_EDITOR = 'retire-binding-member-lists'

export type MigratedAccess = BindingAccess & { retiredMemberList?: RetiredMemberList }

export type MemberListPlan = { change: 'owner' | 'team'; access: MigratedAccess }

/** Whether a stored list names anyone besides its owner, or several members without one. */
export function namesOthers(access: BindingAccess | undefined): boolean {
  const list = access?.memberAllowList

  if (!Array.isArray(list) || list.includes('*')) return false
  const members = new Set(list)
  const owner = access?.ownerUserId

  return owner ? [...members].some((id) => id !== owner) : members.size > 1
}

/** What a binding's stored access becomes, or null when it is already private or team. */
export function planMemberList(
  access: MigratedAccess | undefined,
  now: Date,
): MemberListPlan | null {
  if (!access || !Array.isArray(access.memberAllowList) || access.retiredMemberList) return null
  const list = access.memberAllowList
  const retiredMemberList = {
    memberAllowList: list,
    ownerUserId: access.ownerUserId ?? null,
    updatedAt: access.updatedAt,
    updatedBy: access.updatedBy,
    retiredAt: now,
  }

  if (namesOthers(access)) {
    return {
      change: 'team',
      access: {
        ...access,
        memberAllowList: ['*'],
        updatedAt: now,
        updatedBy: MIGRATION_EDITOR,
        retiredMemberList,
      },
    }
  }
  if (access.ownerUserId || list.includes('*') || list.length === 0) return null

  return {
    change: 'owner',
    access: { ...access, ownerUserId: list[0], retiredMemberList },
  }
}

/** The access a migrated binding had before, or null when it was not migrated. */
export function restoredAccess(access: MigratedAccess | undefined): BindingAccess | null {
  const retired = access?.retiredMemberList

  if (!retired) return null
  const { retiredMemberList: _, ownerUserId: __, ...rest } = access

  return {
    ...rest,
    memberAllowList: retired.memberAllowList,
    updatedAt: retired.updatedAt,
    updatedBy: retired.updatedBy,
    ...(retired.ownerUserId ? { ownerUserId: retired.ownerUserId } : {}),
  }
}

/** One line for the operator: who could use the binding before and after. */
export function describeChange(before: BindingAccess, after: BindingAccess): string {
  const list = (access: BindingAccess) => `[${access.memberAllowList.join(',')}]`

  return (
    `owner=${before.ownerUserId ?? '-'} members=${list(before)} ` +
    `-> owner=${after.ownerUserId ?? '-'} members=${list(after)}`
  )
}

type StoredBinding = { id?: unknown; access?: MigratedAccess }
type Found = { teamId: ObjectId; collection: string; id: ObjectId; access: MigratedAccess }

/** Every binding with stored access, across all teams and providers. */
async function* storedBindings(): AsyncGenerator<Found> {
  for await (const doc of teamByosBindings().find({})) {
    for (const [collection, value] of Object.entries(doc)) {
      if (!Array.isArray(value)) continue
      for (const binding of value as StoredBinding[]) {
        if (!(binding.id instanceof ObjectId) || !binding.access) continue
        yield { teamId: doc._id, collection, id: binding.id, access: binding.access }
      }
    }
  }
}

/** Writes the new access only while the binding's access is still the one that was read. */
async function writeAccess(found: Found, next: BindingAccess): Promise<boolean> {
  const read = found.access
  const result = await teamByosBindings().updateOne(
    { _id: found.teamId },
    { $set: { [`${found.collection}.$[binding].access`]: next } },
    {
      arrayFilters: [
        {
          'binding.id': found.id,
          'binding.access.memberAllowList': read.memberAllowList,
          'binding.access.updatedAt': read.updatedAt,
          'binding.access.retiredMemberList': read.retiredMemberList ?? { $exists: false },
        },
      ],
    },
  )

  return result.modifiedCount > 0
}

/** Prints database connections whose own member list names others; they are not changed. */
async function reportDatabaseConnections(): Promise<void> {
  const cursor = databaseConnections().find({}, { projection: { teamId: 1, access: 1 } })

  for await (const connection of cursor) {
    if (!namesOthers(connection.access)) continue
    console.log(
      `team ${String(connection.teamId)} database connection ${connection._id.toHexString()}: ` +
        `not changed, owner=${connection.access.ownerUserId ?? '-'} ` +
        `members=[${connection.access.memberAllowList.join(',')}]`,
    )
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const rollback = process.argv.includes('--rollback')
  const now = new Date()
  const counts = { owner: 0, team: 0, restored: 0, skipped: 0 }

  await connectDb()
  try {
    for await (const found of storedBindings()) {
      const plan = rollback ? null : planMemberList(found.access, now)
      const next = rollback ? restoredAccess(found.access) : plan?.access

      if (!next) continue
      const change = plan?.change ?? 'restored'
      const written = !apply || (await writeAccess(found, next))

      console.log(
        `team ${found.teamId.toHexString()} ${found.collection} ${found.id.toHexString()}: ` +
          `${written ? change : 'skipped, changed since read'}, ${describeChange(found.access, next)}`,
      )
      counts[written ? change : 'skipped'] += 1
    }
    if (!rollback) await reportDatabaseConnections()
    console.log(
      `${apply ? 'applied' : 'dry run, nothing written'}: ${String(counts.team)} to team, ` +
        `${String(counts.owner)} owner recorded, ${String(counts.restored)} restored, ` +
        `${String(counts.skipped)} skipped`,
    )
  } finally {
    await closeDb()
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
