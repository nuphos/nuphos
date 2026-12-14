import { z } from 'zod'

/** What a request_user_decision question is about: its changes remind the agent of it, and the conversations it names are told the answer. */
const aboutField = z
  .array(z.string().trim().min(1).max(300))
  .min(1)
  .max(5)
  .describe(
    'What the question is about: the `id` of a resource linked to this conversation (bind_session_resource / list_session_resources) or the threadId of another conversation you own in this team (e.g. a sub-agent thread, or the session that will act on the answer): that conversation is told the answer too.',
  )

/** When it stops mattering: the expiry sweep then withdraws it, as withdraw_user_decision would. */
const expiresAtField = z
  .string()
  .datetime({ offset: true })
  .refine((at) => Date.parse(at) > Date.now(), 'expiresAt must be in the future')
  .describe(
    'When the question stops mattering, such as whether to join a meeting before it ends, as an ISO time with Z or an offset. It is then withdrawn unanswered and you are not told, so no answer by then means no.',
  )

/** What a question is about, and when it stops mattering. */
export const contextFields = { about: aboutField.optional(), expiresAt: expiresAtField.optional() }
