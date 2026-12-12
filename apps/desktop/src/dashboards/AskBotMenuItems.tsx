import { ChevronRight, MessageCircle } from 'lucide-react'
import { useState } from 'react'

import { AgentAvatar } from '../components/agent/AgentAvatar'
import { SearchBox } from '../components/Toolbar'
import { MenuContent, MenuItem, MenuSubmenu, MenuSubmenuTrigger } from '../components/ui/menu'
import { t } from '../i18n'

import { ASK_BOT_SEARCH_MIN, searchBots } from './askBot'

import type { AskableBot } from './askBot'

export type AskBotChoices = { direct: AskableBot | null; choices: AskableBot[] }

/** Keys the search box leaves to the menu: closing it, and moving into the list. */
const MENU_KEYS = new Set(['Escape', 'Tab', 'ArrowUp', 'ArrowDown'])

function BotFace({ bot }: { bot: AskableBot }) {
  return <AgentAvatar agentId={bot.id} avatar={bot.avatar} size={16} showBadge={false} />
}

/** "Ask <Bot>" and "Ask a Bot ▸" in a dashboard panel's menu. */
export function AskBotMenuItems({
  menu,
  onAsk,
}: {
  menu: AskBotChoices
  onAsk: (bot: AskableBot) => void
}) {
  const [query, setQuery] = useState('')
  const { direct, choices } = menu
  const searchable = choices.length > ASK_BOT_SEARCH_MIN
  const shown = searchable ? searchBots(choices, query) : choices

  return (
    <>
      {direct && (
        <MenuItem icon={<BotFace bot={direct} />} onClick={() => onAsk(direct)}>
          <span className="truncate">{t('Ask {name}', { name: direct.name })}</span>
        </MenuItem>
      )}
      {choices.length > 0 && (
        <MenuSubmenu
          onOpenChange={(open) => {
            if (!open) setQuery('')
          }}
        >
          <MenuSubmenuTrigger
            icon={<MessageCircle className="h-3.5 w-3.5" />}
            chevron={<ChevronRight className="h-3.5 w-3.5" strokeWidth={2} />}
          >
            {t('Ask a Bot')}
          </MenuSubmenuTrigger>
          <MenuContent alignOffset={-6} className="w-[260px]">
            {searchable && (
              // Keys typed here are the query: the menu would take a letter as
              // typeahead and move focus off the box. Leaving and moving to the list still work.
              <div
                className="px-1.5 pb-1.5 pt-1.5"
                onKeyDown={(event) => {
                  if (!MENU_KEYS.has(event.key)) event.stopPropagation()
                }}
              >
                <SearchBox filter={query} onFilterChange={setQuery} fill label={t('Search Bots')} />
              </div>
            )}
            <div className="max-h-64 overflow-y-auto scrollbar-thin">
              {shown.length === 0 ? (
                <div className="px-2 py-2 text-[12px] text-tertiary">
                  {t('No Bots match your search.')}
                </div>
              ) : (
                shown.map((bot) => (
                  <MenuItem key={bot.id} icon={<BotFace bot={bot} />} onClick={() => onAsk(bot)}>
                    <span className="truncate">{bot.name}</span>
                  </MenuItem>
                ))
              )}
            </div>
          </MenuContent>
        </MenuSubmenu>
      )}
    </>
  )
}
