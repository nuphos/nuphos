import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { publicView } from './shared'

import type { DatabaseConnection } from '@/models'

describe('publicView', () => {
  test("shows an admin a database connection's chosen members as stored", () => {
    const connection = {
      _id: new ObjectId(),
      name: 'orders',
      access: {
        memberAllowList: ['u1', 'u2'],
        ownerUserId: 'u1',
        agentPolicy: { metadata: true, query: false },
        updatedAt: new Date(),
        updatedBy: 'u1',
      },
      createdAt: new Date(),
      createdBy: 'u1',
    } as unknown as DatabaseConnection

    expect(publicView(connection, 'admin', 'ADMINISTRATOR').access?.memberAllowList).toEqual([
      'u1',
      'u2',
    ])
  })
})
