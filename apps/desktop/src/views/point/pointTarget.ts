/**
 * Where the question goes, from where the last one went: the same place while it is still
 * offered, else a new task. `current` needs a task open in Nuphos, a Bot's id the Bot listed;
 * until the Bots are listed (`null`) a remembered Bot waits as a new task.
 */
export function pointTarget(
  saved: string,
  task: boolean,
  bots: readonly { id: string }[] | null,
): string {
  if (saved === 'current') return task ? saved : 'new'
  if (saved === 'new' || !bots?.some((bot) => bot.id === saved)) return 'new'

  return saved
}

/** The task or Bot a question went to (title '' when unknown); null for a new task. */
export type SentInto = { bot: boolean; title: string }

/** Where the Sent card says the question went. */
export function sentInto(
  target: string,
  task: string | null,
  bots: readonly { id: string; name: string }[] | null,
): SentInto | null {
  if (target === 'new') return null
  const bot = bots?.find((item) => item.id === target)

  return bot ? { bot: true, title: bot.name } : { bot: false, title: task ?? '' }
}
