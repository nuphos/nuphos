// The options the server writes on a card itself, never an agent. It acts on them, so an app sends
// them as they are from an end-to-end encrypted team too. The Desktop app imports this file.

/** A `computer` card's answers, which its clients draw as its own buttons. */
export const COMPUTER_OPTIONS = ["I'm done", 'Skip'] as const
/** A manage_connector card's answers. */
export const APPROVAL_OPTIONS = ['Approve', 'Cancel'] as const

const SERVER_OPTIONS: readonly string[] = [...COMPUTER_OPTIONS, ...APPROVAL_OPTIONS]

export const isServerOption = (choice: string) => SERVER_OPTIONS.includes(choice)
