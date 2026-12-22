// #7239: inviting another Bot into a 1-on-1 Bot chat is refused on both channel_invite and REST,
// while a group chat with one Bot still accepts invites.
import assert from 'node:assert/strict'

import { agentEvents, agentLog } from '../agent-log.ts'
import { client } from '../binding-access-scenarios.ts'
import { openBotChat } from '../channel-quotes.ts'
import { until } from '../processes.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'

async function callApi<T>(stack: Stack, method: string, path: string, body?: object) {
  const response = await fetch(`${stack.apiUrl}${path}?teamId=${stack.teamId}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify({ teamId: stack.teamId, ...body }) } : {}),
  })

  return { status: response.status, body: (await response.json().catch(() => null)) as T }
}

export default {
  name: '1-on-1 Bot chat refuses another Bot while group chats still accept invites (#7239)',
  expected: /\/agent\/conversations\/[^"]+\/agents","status":403,"error_code":"not_shareable"/u,
  run: async (page, stack) => {
    const dm = agentLog(stack).find((entry) => entry.event === 'channel')?.detail

    if (!dm) throw new Error('The Bot has not answered in its chat yet')
    const initial = await callApi<{ agents: { sessionId: string }[] }>(
      stack,
      'GET',
      `/agent/conversations/${dm}/agents`,
    )
    const botId = initial.body.agents[0]?.sessionId

    if (!botId) throw new Error('The Bot chat has no Bot')
    const second = await callApi<{ sessionId: string }>(stack, 'POST', '/agent/bots', {
      title: 'E2E Helper Bot',
      avatar: '05-rembrandt',
    })

    assert.equal(second.status, 201)
    const secondBotId = second.body.sessionId
    let groupId: string | undefined
    // The fixture replays this chat's earlier calls, local_exec among them, and Nuphos asks
    // before a host tool runs out of Full Access. Nobody answers here, so allow them.
    const api = client(stack.apiUrl, stack.token)
    const before = await api('GET', `/agent/auto-mode/bypass?sessionId=${botId}`)
    const mode = (bypass: boolean) =>
      api('PUT', '/agent/auto-mode/bypass', { sessionId: botId, bypass })

    await mode(true)
    try {
      // 1. MCP channel_invite against the 1-on-1 Bot chat is refused and points to channel_create.
      const dmFrom = agentLog(stack).length
      const dmInviteArgs = JSON.stringify({
        label: 'Invite helper Bot',
        channelId: dm,
        agents: [secondBotId],
      })
      const dmMarker = 'E2E_DELIVERY:dm-invite-7239'
      const dmPost = await callApi(stack, 'POST', `/agent/conversations/${dm}/channel-messages`, {
        text: `Invite helper E2E_CALL channel_invite ${dmInviteArgs} ${dmMarker}`,
      })

      assert.equal(dmPost.status, 201)
      await until('channel_invite on 1-on-1 Bot chat to finish', async () =>
        agentEvents(stack).includes(`finish ${dmMarker}`),
      )
      const dmCall = agentLog(stack)
        .slice(dmFrom)
        .find((entry) => entry.event === 'called' && entry.name === 'channel_invite')

      assert.ok(dmCall, 'channel_invite was not logged for the 1-on-1 Bot chat')
      const dmCallText = JSON.stringify(dmCall.result)

      assert.match(dmCallText, /"isError":true/u)
      assert.match(dmCallText, /channel_create/u)
      const dmAgentsAfterMcp = await callApi<{ agents: { sessionId: string }[] }>(
        stack,
        'GET',
        `/agent/conversations/${dm}/agents`,
      )

      assert.deepEqual(
        dmAgentsAfterMcp.body.agents.map((agent) => agent.sessionId),
        [botId],
      )

      // 2. Direct REST POST /conversations/:sessionId/agents on the 1-on-1 Bot chat returns 403.
      const restRefused = await callApi<{ error?: { code?: string } }>(
        stack,
        'POST',
        `/agent/conversations/${dm}/agents`,
        { sessionId: secondBotId },
      )

      assert.equal(restRefused.status, 403)
      assert.equal(restRefused.body?.error?.code, 'not_shareable')
      const dmParticipants = await callApi<{ shareable: boolean; participants: unknown[] }>(
        stack,
        'GET',
        `/agent/conversations/${dm}/participants`,
      )

      assert.equal(dmParticipants.body.shareable, false)
      assert.equal(dmParticipants.body.participants.length, 1)
      await openBotChat(page)
      assert.equal(await page.getByRole('button', { name: 'Members' }).count(), 0)

      // 3. A group chat with one Bot still accepts channel_invite for another Bot.
      const created = await callApi<{ sessionId: string }>(stack, 'POST', '/agent/channels', {
        title: 'E2E Group Invite 7239',
        group: true,
      })

      assert.equal(created.status, 201)
      groupId = created.body.sessionId
      const addedFirst = await callApi(stack, 'POST', `/agent/conversations/${groupId}/agents`, {
        sessionId: botId,
      })

      assert.equal(addedFirst.status, 200)
      const groupFrom = agentLog(stack).length
      const groupInviteArgs = JSON.stringify({
        label: 'Invite helper Bot to group',
        channelId: groupId,
        agents: [secondBotId],
      })
      const groupMarker = 'E2E_DELIVERY:group-invite-7239'
      // Ask from the Bot's own DM so posting in groupId does not wake secondBotId before teardown.
      const groupPost = await callApi(
        stack,
        'POST',
        `/agent/conversations/${dm}/channel-messages`,
        { text: `Invite helper E2E_CALL channel_invite ${groupInviteArgs} ${groupMarker}` },
      )

      assert.equal(groupPost.status, 201)
      await until('channel_invite on group chat to finish', async () =>
        agentEvents(stack).includes(`finish ${groupMarker}`),
      )
      const groupCall = agentLog(stack)
        .slice(groupFrom)
        .find((entry) => entry.event === 'called' && entry.name === 'channel_invite')

      assert.ok(groupCall, 'channel_invite was not logged for the group chat')
      assert.doesNotMatch(JSON.stringify(groupCall.result), /"isError":true/u)
      const groupAgents = await callApi<{ agents: { sessionId: string }[] }>(
        stack,
        'GET',
        `/agent/conversations/${groupId}/agents`,
      )

      assert.deepEqual(
        groupAgents.body.agents.map((agent) => agent.sessionId),
        [botId, secondBotId],
      )
    } finally {
      await mode((before.body as { bypass: boolean }).bypass)
      if (groupId)
        await callApi(stack, 'PATCH', `/agent/conversations/${groupId}/archive`, { archived: true })
      await callApi(stack, 'PATCH', `/agent/conversations/${secondBotId}/archive`, {
        archived: true,
      })
    }
  },
} satisfies Scenario
