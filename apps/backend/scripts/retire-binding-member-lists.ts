#!/usr/bin/env bun
// One-off for #7212, run after the backend that connects a `members` share
// choice as private has deployed. Sharing is reduced to private and team
// (`['*']`), so each stored member list becomes one of them: a list of one
// member with no recorded owner records that member as owner and stays
// private; a list naming anyone besides its owner, or several members without
// an owner, becomes `['*']`, usable by every member the team's roles allow.
//
// Before a binding changes, its access is copied into
// `access.retiredMemberList` on the binding itself, and every change is
// printed. `--rollback` puts each copy back and removes it. Runs from a
// backend pod. Dry run unless --apply; a write applies only while the stored
// list is still the one read, and a second run changes nothing.

import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '../src/lib/db'
import { teamByosBindings } from '../src/models'

import type { BindingAccess } from '../src/models'

/** The binding's access before this migration, kept on the binding for `--rollback`. */
export type RetiredMemberList = {
  memberAllowList: string[]
  ownerUserId: string | null
  updatedAt: Date | null
  updatedBy: string | null
}

export type MigratedAccess = BindingAccess & { retiredMemberList?: RetiredMemberList }

export type MemberListPlan = { change: 'owner' | 'team'; access: MigratedAccess }

/** What a binding's stored access becomes, or null when it is already private or team. */
export function planMemberList(
  access: MigratedAccess | undefined,
  now: Date,
): MemberListPlan | null {
  if (!access || !Array.isArray(access.memberAllowList) || access.retiredMemberList) return null
  const list = access.memberAllowList

  if (list.includes('*')) return null
  const members = [...new Set(list)]
  const owner = access.ownerUserId
  const retiredMemberList: RetiredMemberList = {
    memberAllowList: list,
    ownerUserId: owner ?? null,
    updatedAt: access.updatedAt ?? null,
    updatedBy: access.updatedBy ?? null,
  }

  if (owner ? members.every((id) => id === owner) : members.length === 0) return null
  if (!owner && members.length === 1) {
    return {
      change: 'owner',
      access: { ...access, ownerUserId: members[0], updatedAt: now, retiredMemberList },
    }
  }

  return {
    change: 'team',
    access: { ...access, memberAllowList: ['*'], updatedAt: now, retiredMemberList },
  }
}

/** The access a migrated binding had before, or null when it was not migrated. */
export function restoredAccess(access: MigratedAccess | undefined): BindingAccess | null {
  const retired = access?.retiredMemberList

  if (!retired) return null

  return {
    memberAllowList: retired.memberAllowList,
    ...(retired.ownerUserId ? { ownerUserId: retired.ownerUserId } : {}),
    updatedAt: retired.updatedAt ?? access.updatedAt,
    updatedBy: retired.updatedBy ?? access.updatedBy,
  }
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

/**
 * Writes the new access only while the binding's access is the one that was read: an
 * access edit in between replaces the list, bumps `updatedAt` and drops the snapshot.
 */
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
          'binding.access.updatedAt': read.updatedAt ?? null,
          'binding.access.retiredMemberList': read.retiredMemberList ?? { $exists: false },
        },
      ],
    },
  )

  return result.modifiedCount > 0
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
      const listed = String(found.access.memberAllowList.length)

      console.log(
        `team ${found.teamId.toHexString()} ${found.collection} ${found.id.toHexString()}: ` +
          `${change}, ${listed} listed before`,
      )
      if (apply && !(await writeAccess(found, next))) counts.skipped += 1
      else counts[change] += 1
    }
    const verb = apply ? 'done' : 'dry-run'

    console.log(
      rollback
        ? `${verb}: ${String(counts.restored)} binding(s) restored, ${String(counts.skipped)} changed since and skipped`
        : `${verb}: ${String(counts.owner)} single-member list(s) recorded their owner, ` +
            `${String(counts.team)} list(s) shared with the team, ${String(counts.skipped)} changed since and skipped`,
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
