import type { BotTemplateCard } from './botTemplates'

const fold = (text: string) => text.toLocaleLowerCase()

/** The templates whose name, category, summary, highlights or integrations hold every word typed. */
export function filterBotTemplates(templates: BotTemplateCard[], query: string) {
  const words = fold(query).split(/\s+/).filter(Boolean)

  if (words.length === 0) return templates

  return templates.filter((template) => {
    const haystack = fold(
      [
        template.name,
        template.category,
        template.summary,
        template.author,
        ...template.highlights,
        ...template.integrations.map((item) => item.name),
      ].join('\n'),
    )

    return words.every((word) => haystack.includes(word))
  })
}

/** One section per category, in the order the catalog first names each one. */
export function groupBotTemplates(templates: BotTemplateCard[]) {
  const groups = new Map<string, BotTemplateCard[]>()

  for (const template of templates) {
    const list = groups.get(template.category)

    if (list) list.push(template)
    else groups.set(template.category, [template])
  }

  return [...groups].map(([category, list]) => ({ category, templates: list }))
}
