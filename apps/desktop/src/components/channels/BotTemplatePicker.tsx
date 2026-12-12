import { BadgeCheck, Search } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { BotAvatarImage } from '../agent/BotAvatarImage'
import { Modal } from '../Modal'
import { Button } from '../ui/button'

import { useBotTemplates } from './botTemplates'
import { filterBotTemplates, groupBotTemplates } from './botTemplateSearch'

import type { BotTemplateCard } from './botTemplates'

/** "Start from a template": the catalog from nuphos/bot-templates, searchable and grouped by category. */
export function BotTemplatePicker({
  onPick,
  onClose,
}: {
  onPick: (template: { id: string; version: string }) => void
  onClose: () => void
}) {
  const templates = useBotTemplates()
  const [query, setQuery] = useState('')
  const all = templates.data ?? []
  const groups = groupBotTemplates(filterBotTemplates(all, query))

  return (
    <Modal open title={t('Start from a template')} width={560} onClose={onClose}>
      {all.length > 0 && (
        // Stays put while the list under it scrolls.
        <div className="sticky top-0 z-10 bg-surface-sheet px-5 pb-3 pt-4">
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tertiary"
              strokeWidth={2}
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t('Search templates')}
              placeholder={t('Search templates')}
              className="h-8 w-full rounded-lg border border-line-control/55 bg-transparent pl-8 pr-2.5 text-[12.5px] text-primary outline-none placeholder:text-tertiary focus:border-line-control"
            />
          </div>
        </div>
      )}
      <div className={`space-y-5 px-5 pb-5 text-sm text-primary ${all.length > 0 ? '' : 'pt-5'}`}>
        {templates.isPending && <p className="text-secondary">{t('Loading templates…')}</p>}
        {templates.isError && (
          <div className="space-y-3">
            <p role="alert">{t('Could not load Bot templates.')}</p>
            <Button variant="secondary" onClick={() => void templates.refetch()}>
              {t('Retry')}
            </Button>
          </div>
        )}
        {templates.data?.length === 0 && <p className="text-secondary">{t('No templates yet.')}</p>}
        {all.length > 0 && groups.length === 0 && (
          <p className="text-secondary">{t('No templates match.')}</p>
        )}
        {groups.map((group) => (
          <section key={group.category} className="space-y-2">
            <h3 className="border-b border-line-control pb-1.5 text-[12.5px] font-medium text-secondary">
              {group.category}
            </h3>
            {group.templates.map((template) => (
              <TemplateRow key={template.id} template={template} onPick={onPick} />
            ))}
          </section>
        ))}
      </div>
    </Modal>
  )
}

function TemplateRow({
  template,
  onPick,
}: {
  template: BotTemplateCard
  onPick: (template: { id: string; version: string }) => void
}) {
  return (
    <button
      type="button"
      onClick={() => onPick({ id: template.id, version: template.version })}
      className="flex w-full items-start gap-3 rounded-xl border border-line-control p-3 text-left hover:bg-[var(--sidebar-overlay-hover)]"
    >
      <BotAvatarImage file={template.avatar} className="size-10 shrink-0 object-contain" />
      <span className="min-w-0 space-y-0.5">
        <span className="flex items-center gap-1 font-medium">
          {template.name}
          {template.official && (
            <BadgeCheck
              className="size-3.5 text-secondary"
              aria-label={t('Official template by {author}', { author: template.author })}
            />
          )}
        </span>
        <span className="block text-secondary">{template.summary}</span>
      </span>
    </button>
  )
}
