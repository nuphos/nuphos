import { afterEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'

import { isEmailConfigured, sendEmail } from './email'
import { buildInvitationEmail } from './team-invitations'

const realFetch = globalThis.fetch
const realEmail = { ...config.email }
const message = { to: 'a@example.com', subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' }

type Captured = { url: string; init: RequestInit }

afterEach(() => {
  globalThis.fetch = realFetch
  Object.assign(config.email, realEmail)
})

function stubFetch(status: number, body = ''): Captured[] {
  const calls: Captured[] = []

  globalThis.fetch = ((url: string, init: RequestInit) => {
    calls.push({ url, init })

    return Promise.resolve(new Response(body, { status }))
  }) as unknown as typeof fetch

  return calls
}

function configure(email: Partial<typeof config.email>) {
  Object.assign(config.email, {
    resendApiKey: undefined,
    from: 'Nuphos <noreply@example.com>',
    ...email,
  })
}

describe('isEmailConfigured', () => {
  test('requires the Resend key', () => {
    configure({})
    expect(isEmailConfigured()).toBe(false)

    configure({ resendApiKey: 're_key' })
    expect(isEmailConfigured()).toBe(true)
  })

  test('requires a sender address', () => {
    configure({ resendApiKey: 're_key', from: undefined })
    expect(isEmailConfigured()).toBe(false)
  })
})

describe('sendEmail', () => {
  test('posts to Resend with the Resend key', async () => {
    configure({ resendApiKey: 're_key' })
    const calls = stubFetch(200)

    await sendEmail(message)

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.resend.com/emails')
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer re_key')
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      from: 'Nuphos <noreply@example.com>',
      to: ['a@example.com'],
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
    })
  })

  test('names the provider in a failed send', async () => {
    configure({ resendApiKey: 're_key' })
    stubFetch(422, '{"message":"domain not verified"}')

    await expect(sendEmail(message)).rejects.toThrow(
      'Resend send failed: HTTP 422 — {"message":"domain not verified"}',
    )
  })

  test('sends an invitation for a team name with a line break', async () => {
    configure({ resendApiKey: 're_key' })
    const calls: string[] = []

    // Like Resend, refuse a subject with a line break.
    globalThis.fetch = ((_url: string, init: RequestInit) => {
      const { subject } = JSON.parse(init.body as string) as { subject: string }

      calls.push(subject)

      return Promise.resolve(
        /[\r\n]/.test(subject)
          ? new Response('The \\n is not allowed in the subject field', { status: 422 })
          : new Response('', { status: 200 }),
      )
    }) as unknown as typeof fetch

    const invitation = buildInvitationEmail({
      to: 'a@example.com',
      teamName: 'Acme\r\nLabs',
      inviterName: 'Ada',
    })

    await expect(sendEmail({ to: 'a@example.com', ...invitation })).resolves.toBeUndefined()

    expect(calls).toEqual(["You're invited to Acme Labs on Nuphos"])
  })

  test('names the missing key', async () => {
    configure({})

    await expect(sendEmail(message)).rejects.toThrow('RESEND_API_KEY / NUPHOS_EMAIL_FROM')
  })
})
