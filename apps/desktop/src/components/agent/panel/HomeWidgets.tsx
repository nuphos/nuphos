import { useEffect, useRef, useState } from 'react'

import { addCard } from './homeAddCard'
import { DelayedPanelReveal } from './homeAnimation'
import { isKnownCard, teamCardHeight } from './homeCardCatalog'
import { HomeCardGallery } from './homeCardGallery'
import { GithubCard } from './homeCards'
import { AddCardButton } from './homeGalleryParts'
import { HomeGrid } from './homeGrid'
import { HomeMetricCard } from './homeMetricLive'
import { DeletedPinsNotice } from './homePanelCard'
import { pinKey, runnerKey, withoutPins } from './homePins'
import { PinnedCard } from './homeRunnerCard'
import { TeamActivityCard } from './homeTeamCard'
import {
  GRID_COLUMNS,
  HOME_GRID_VERSION,
  cardLabel,
  fitOldSizes,
  metricKey,
  panelKey,
  toggleItem,
} from './homeWidgetSettings'
import { useHomeLayout } from './useHomeLayout'
import { useTeamSize } from './useTeamSize'

import type { HomeCardKind } from './homeCardCatalog'
import type { HomePin } from './homePins'
import type { HomeGithubCard, HomeLayout, HomeMetricCard as Metric } from './homeWidgetSettings'

const newId = () => crypto.randomUUID().slice(0, 8)
const HIGHLIGHT_MS = 1800

// Saved with the sizes as fitted, so a card resized back to an old default stays so.
const versioned = (next: HomeLayout): HomeLayout => ({ ...next, gridVersion: HOME_GRID_VERSION })

/**
 * The configurable cards under the home composer, added from the card
 * gallery that Add card opens: team activity on or off, any
 * number of pull request and CI cards (each changed later from its own ⋯
 * menu), metric cards about the agents' work, and every pinned dashboard
 * panel or Board runner as a card. Cards added in the gallery are outlined for a moment
 * once it closes.
 * Team activity is left out while the user is the team's only member.
 */
export function HomeWidgets({
  teamId,
  isTeamAdmin = false,
  onOpenConversation,
  onOpenNuphosLink,
  revealAt,
}: {
  teamId: string
  /** When the first block slides in; each card after it follows 150ms later. */
  revealAt: number
  /** Administrators can make their layout the team default. */
  isTeamAdmin?: boolean
  /** Opens a conversation picked from a card. */
  onOpenNuphosLink?: (href: string) => boolean
  onOpenConversation?: (sessionId: string, title: string) => void
}) {
  const home = useHomeLayout(teamId)
  const [galleryOpen, setGalleryOpen] = useState(false)
  // The cards added in the gallery, outlined for a moment once it has closed.
  const [highlight, setHighlight] = useState<string[]>([])
  // Pins whose panel or dashboard was deleted: left out of the grid, offered for removal below it.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  // Grid keys of the cards added while the gallery is open, in order.
  const added = useRef<string[]>([])

  useEffect(() => {
    if (highlight.length === 0) return
    const timer = setTimeout(() => setHighlight([]), HIGHLIGHT_MS)

    return () => clearTimeout(timer)
  }, [highlight])
  // Null until the team's size is first known on this machine.
  const members = useTeamSize(teamId)
  const hasTeammates = (members ?? 0) > 1
  const teamHeight = teamCardHeight(members ?? 2)

  if (!home.layout) return null
  // Until the team's size is known, team activity keeps the size it was saved at.
  const settings = fitOldSizes(home.layout, members === null ? 8 : teamHeight)
  // Saved without the new grid version until the team's size is known, so team activity still fits.
  const update = (next: HomeLayout) => home.update(members === null ? next : versioned(next))
  const setGithub = (github: HomeGithubCard[]) => update({ ...settings, github })
  const metrics = settings.metrics ?? []
  const setMetrics = (next: Metric[]) => update({ ...settings, metrics: next })
  const runners = settings.runners ?? []
  const pins: HomePin[] = [...settings.panels, ...runners]
  const togglePin = (pin: HomePin) =>
    update(
      'boardId' in pin
        ? { ...settings, runners: toggleItem(runners, pin, runnerKey) }
        : { ...settings, panels: toggleItem(settings.panels, pin, panelKey) },
    )
  const add = (kind: HomeCardKind, github?: Pick<HomeGithubCard, 'repos' | 'statuses'>) => {
    if (kind === 'panel') return
    const next = addCard(settings, kind, newId(), github)

    update(next.layout)
    added.current = [...added.current, next.key]
  }
  const forget = (key: string) => {
    added.current = added.current.filter((k) => k !== key)
  }
  const markGone = (key: string) =>
    setGone((prev) => (prev.has(key) ? prev : new Set(prev).add(key)))
  const goneCount = pins.filter((pin) => gone.has(pinKey(pin))).length
  const removeGone = () => update(withoutPins(settings, gone))
  const pinFromGallery = (pin: HomePin) => {
    const key = pinKey(pin)

    if (pins.some((p) => pinKey(p) === key)) forget(key)
    else added.current = [...added.current, key]
    togglePin(pin)
  }
  // Closing shows every card added in this visit, the first scrolled into view.
  const setGallery = (open: boolean) => {
    setGalleryOpen(open)
    if (!open) setHighlight(added.current)
    added.current = []
  }

  const cards = [
    // Shown while the members load, as its skeleton, so it does not appear late.
    settings.team && (hasTeammates || members === null) && (
      <TeamActivityCard key="team" teamId={teamId} onOpenConversation={onOpenConversation} />
    ),
    // Cards of a kind this desktop does not know, saved by a newer one, are left out.
    ...settings.github
      .filter(isKnownCard)
      .map((card) => (
        <GithubCard
          key={`gh:${card.id}`}
          teamId={teamId}
          onOpenNuphosLink={onOpenNuphosLink}
          card={card}
          onChange={(next) => setGithub(settings.github.map((c) => (c.id === card.id ? next : c)))}
          onRemove={() => setGithub(settings.github.filter((c) => c.id !== card.id))}
        />
      )),
    ...metrics
      .filter(isKnownCard)
      .map((card) => (
        <HomeMetricCard
          key={metricKey(card)}
          teamId={teamId}
          card={card}
          hasTeammates={hasTeammates}
          onChange={(next) => setMetrics(metrics.map((c) => (c.id === card.id ? next : c)))}
          onRemove={() => setMetrics(metrics.filter((c) => c.id !== card.id))}
          onOpenConversation={onOpenConversation}
        />
      )),
    ...pins
      .filter((pin) => !gone.has(pinKey(pin)))
      .map((pin) => (
        <PinnedCard
          key={pinKey(pin)}
          teamId={teamId}
          pin={pin}
          onOpenNuphosLink={onOpenNuphosLink}
          onUnpin={() => togglePin(pin)}
          onGone={() => markGone(pinKey(pin))}
        />
      )),
  ].filter((card) => card !== false)

  return (
    <div className="mb-6">
      {cards.length > 0 && (
        <HomeGrid
          cards={cards}
          saved={settings.grid}
          sizes={{ team: { w: GRID_COLUMNS, h: teamHeight } }}
          highlight={highlight}
          onChange={(grid) => update({ ...settings, grid })}
          label={(key) => cardLabel(settings, key)}
          revealAt={revealAt}
        />
      )}
      <DelayedPanelReveal
        // Below the cards, after the last of them has slid in.
        delayMs={revealAt + 150 * cards.length}
        className="mt-3 flex flex-col items-center gap-2"
      >
        <DeletedPinsNotice count={goneCount} onRemove={removeGone} />
        <AddCardButton onClick={() => setGalleryOpen(true)} />
        <HomeCardGallery
          teamId={teamId}
          open={galleryOpen}
          onOpenChange={setGallery}
          layout={settings}
          hasTeammates={hasTeammates}
          customized={home.customized}
          isTeamAdmin={isTeamAdmin}
          onAdd={add}
          onRemove={(kind) => {
            if (kind !== 'team') return
            update({ ...settings, team: false })
            forget('team')
          }}
          onTogglePin={pinFromGallery}
          onReset={home.resetToTeamDefault}
          onSetTeamDefault={() => home.setAsTeamDefault(versioned(settings))}
        />
      </DelayedPanelReveal>
    </div>
  )
}
