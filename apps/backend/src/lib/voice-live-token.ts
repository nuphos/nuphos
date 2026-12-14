// The Gemini Live API token a voice call connects with (#7096). It is single use,
// expires with the call's lease and locks everything the voice model runs with: the
// model, the prompt and its one tool, `ask_nuphos`, which hands every request to the
// conversation's own agent. Only session resumption is left to the client's setup.
import { AppError } from '@/lib/errors'

/** How long a minted token may take to open its first connection. */
const CONNECT_MS = 60_000
const GEMINI_API = 'https://generativelanguage.googleapis.com'

export const LIVE_SOCKET =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'

const SYSTEM_INSTRUCTION = `You are the voice of Nuphos on a live call with a member of a team. \
The team's Nuphos agent does the real work in this conversation. Anything about the team's \
systems, code, data, cloud accounts or tasks, and any action, goes to ask_nuphos with the \
caller's full request. Never answer such questions yourself and never invent results. While a \
request runs, say you have passed it on and keep talking with the caller. When a result arrives, \
give its gist in a few sentences; the full answer is in the chat. Keep replies short and natural, \
and speak the caller's language.`

/** Everything the token sets, locked: the client's own setup may only add session resumption. */
function liveSetup(model: string) {
  return {
    model: `models/${model}`,
    generationConfig: { responseModalities: ['AUDIO'] },
    systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
    tools: [
      {
        functionDeclarations: [
          {
            name: 'ask_nuphos',
            description:
              "Hands a request to this conversation's Nuphos agent, which can read and act on the team's systems, code and data. The answer arrives later; keep talking meanwhile.",
            behavior: 'NON_BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                request: {
                  type: 'STRING',
                  description: "The caller's request in full, in their words and language.",
                },
              },
              required: ['request'],
            },
          },
        ],
      },
    ],
    contextWindowCompression: { slidingWindow: {} },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
  }
}

export async function mintLiveToken(apiKey: string, model: string, until: number, now: number) {
  const setup = liveSetup(model)
  const res = await fetch(`${GEMINI_API}/v1beta/auth_tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(until).toISOString(),
      newSessionExpireTime: new Date(now + CONNECT_MS).toISOString(),
      bidiGenerateContentSetup: setup,
      fieldMask: Object.keys(setup).join(','),
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  const token = (await res?.json().catch(() => null)) as { name?: unknown } | null

  if (!res?.ok || typeof token?.name !== 'string')
    throw new AppError(503, 'voice_call_failed', "The call couldn't be connected. Try again.")

  return token.name
}

