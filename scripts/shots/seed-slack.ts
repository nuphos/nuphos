// The team's Slack workspace, as the backend stores an installed app, with one channel linked
// and answered by the Docs helper. The Web API it calls is the e2e stub (stack.ts).
import { addSlackChannel, addSlackUser, sealSlackToken } from '../e2e/slack-stub.ts'

import { call, inDb } from './api.ts'

import type { ShotsStack } from './stack.ts'

const WORKSPACE = 'TDOCSACME'

export const slack = {
  workspace: 'Acme Studio',
  channels: { CDOCSLAUNCH: 'launch', CDOCSDESIGN: 'design-reviews' },
}

export async function seedSlack(stack: ShotsStack, token: string, teamId: string, botId: string) {
  addSlackUser('UDOCSAPP', { team_id: WORKSPACE, email: 'nuphos@example.com', name: 'Nuphos' })
  for (const [id, name] of Object.entries(slack.channels))
    addSlackChannel(id, { name, joined: true, messages: [] })
  inDb(
    stack,
    `const { ObjectId } = await import('mongodb')
    await db.collection('team_byos_bindings').updateOne({ _id: new ObjectId(args.teamId) }, { $push: {
      slackWorkspaces: { id: new ObjectId(), slackTeamId: args.workspace, slackTeamName: args.name,
        botUserId: 'UDOCSAPP', encryptedBotToken: args.sealed, installerSlackUserId: null, scope: '',
        createdAt: new Date(args.at) },
    } }, { upsert: true })`,
    {
      teamId,
      workspace: WORKSPACE,
      name: slack.workspace,
      sealed: sealSlackToken('xoxb-docs'),
      at: '2026-10-01T09:00:00Z',
    },
  )
  for (const channel of Object.keys(slack.channels)) {
    const body = { teamId, slackWorkspaceId: WORKSPACE, slackChannelId: channel }

    await call(stack, 'PUT', '/slack/mappings', token, body)
  }
  await call(stack, 'POST', `/slack/mappings/${WORKSPACE}/CDOCSLAUNCH/bots`, token, {
    teamId,
    botSessionId: botId,
  })
}
