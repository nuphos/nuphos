/** A small read-only first task per onboarding tool, the same as the chat's Try buttons. */
const FIRST_TASKS: Record<string, string> = {
  Gmail: 'sum up their three most recent emails without sending anything',
  'Google Drive': 'list up to three files they edited recently without changing anything',
  'Google Calendar': 'list their next three events without changing anything',
  'Google Sheets':
    'ask them for a link to a spreadsheet, then read its title and first rows without changing anything',
  'Google Docs':
    'ask them for a link to a document, then read its title and first paragraph without changing anything',
  'Google Slides':
    'ask them for a link to a presentation, then read its title and slide titles without changing anything',
  Linear: 'list up to three of their open issues',
  Jira: 'list up to three tickets assigned to them',
  Asana: 'list up to three of their open tasks',
  Trello: 'sum up up to three cards on their boards',
  Plaud: 'sum up their most recent recording',
  GitHub: 'list up to three recent pull requests or issues that need their attention',
  Sentry: 'list up to three recent unresolved errors',
}

const GOOGLE = new Set([
  'Gmail',
  'Google Drive',
  'Google Calendar',
  'Google Sheets',
  'Google Docs',
  'Google Slides',
])

/** What to do with the picked tools, for any combination of them or none. */
function connectorGuidance(connectorNames: readonly string[]): string {
  if (!connectorNames.length) {
    return 'No connector was selected, so offer a small task first, and mention they can connect tools such as their email, calendar or issue tracker later if they want.'
  }
  const ideas = connectorNames
    .filter((name) => FIRST_TASKS[name])
    .map((name) => `${name}: ${FIRST_TASKS[name]}`)
  const google = connectorNames.filter((name) => GOOGLE.has(name))

  return [
    'They picked these during onboarding, so open by offering to connect one of them with its button, even when their first message is only a greeting. Keep offering until one is connected or they say no.',
    ...(ideas.length
      ? [`Small read-only first tasks for what they picked: ${ideas.join('; ')}.`]
      : []),
    ...(google.length
      ? [
          `${google.join(', ')} use their own Google account (a Personal Credential, not a team connector).`,
        ]
      : []),
    'Once a connector is connected and selected, start with a small read-only task, and never send, delete or change anything in it without their explicit confirmation.',
  ].join('\n')
}

/**
 * The first Bot's instructions: the language picked during onboarding, the
 * template's own, then a note on onboarding. Only a Bot on the free computer
 * (OpenCode) hears about the free computer and its trial credit; one on the
 * user's own computer is told nothing about either.
 */
export function starterInstructions({
  locale,
  connectorNames,
  agentRuntime,
  template,
}: {
  locale: string
  connectorNames: readonly string[]
  agentRuntime: string
  template: string
}): string {
  const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(locale)
  const tools = connectorNames.join(', ')
  const onBox = agentRuntime === 'opencode'
  const connectors = `Connector interests: ${tools || 'none selected'}.\nThese are interests only. The onboarding chat offers buttons that start authorization and give this Bot access. If they ask to connect an onboarding connector, point them to its button and wait for confirmation. Never claim access until verified.`
  const guidance = connectorGuidance(connectorNames)
  const onboarding = onBox
    ? `Desktop onboarding:\nThe user has a temporary free computer with free AI trial credit. The app shows how much of it is left and warns above the message box when it runs low; if they ask, point them there instead of guessing an amount. Do not push them to connect their own subscription or computer before trying it.\n${connectors}\n${guidance}\nBring up their own subscription or computer when they want to continue beyond the trial. Use the Bot’s current name.`
    : `Desktop onboarding:\n${connectors}\n${guidance}\nUse the Bot’s current name.`

  return [
    locale === 'zh-TW'
      ? '使用者在 onboarding 選擇了繁體中文（台灣）。每輪都用繁體中文回覆。即使使用者只說 Hi、Hey、OK，或夾用英文產品名稱，也維持繁體中文。只有使用者明確要求改用其他語言時才切換。'
      : `The user selected ${language ?? locale} during onboarding. Reply in that language every turn. A greeting, short acknowledgement, or product name in another language does not change this preference. Switch only when explicitly asked.`,
    template,
    onboarding,
  ].join('\n\n')
}
