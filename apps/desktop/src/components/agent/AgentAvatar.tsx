import { useAgentAvatarBackground, useAgentAvatarPick } from '../../lib/agentAvatarChoices'
import { useAgentRuntimeStates } from '../../lib/agentRuntimeStates'
import { trustedAvatarURL } from '../../lib/avatarUrl'
import {
  botAvatarBackground,
  botAvatarBackgroundColor,
  botAvatarScene,
} from '../../lib/botAvatarBackgrounds'
import { botAvatarFile } from '../../lib/botAvatars'
import { runtimeTurnActive } from '../../lib/runtimeExecution'

import { BotAvatarImage } from './BotAvatarImage'
import { AgentProviderIcon } from './panel/icons'
import { useBotAvatarScene } from './useBotAvatarScene'

import type { AgentProvider } from '../../types/runtime'

/**
 * A Bot wears its face; a Task (no avatar) shows its Runtime's icon. The face
 * stays stable when the title or Runtime changes.
 */
export function AgentAvatar({
  agentId,
  avatar,
  avatarBackground,
  provider,
  size = 24,
  sidebar = false,
  animated = false,
  face = true,
  showBadge = true,
  looping = false,
}: {
  agentId: string
  /** The picked avatar as last fetched; a newer pick seen anywhere in the app wins. */
  avatar?: string
  /** The tint its face sits on, as last fetched; like `avatar`, a newer one seen in the app wins. */
  avatarBackground?: string
  provider?: AgentProvider | null
  size?: number
  sidebar?: boolean
  /** Loops the idle loop while this agent has a running turn. Message rows keep it off; hover still plays it once. */
  animated?: boolean
  /** False: only the Runtime icon, in main's sidebar box (a Tasks row). */
  face?: boolean
  /** False inside a group chat's cluster, whose faces carry no badge. */
  showBadge?: boolean
  /** Loops the idle loop regardless of this agent's own turn (a Bot whose sub-agent works). */
  looping?: boolean
}) {
  const seen = useAgentAvatarPick(agentId)
  const picked = face ? (seen === undefined ? avatar : seen) : undefined
  const seenBackground = useAgentAvatarBackground(agentId)
  const background = seen === undefined ? avatarBackground : seenBackground
  const tint = botAvatarBackgroundColor(background)
  const running = runtimeTurnActive(useAgentRuntimeStates().get(agentId))
  const uploaded = trustedAvatarURL(picked)
  const file = botAvatarFile(agentId, picked)
  const { scene, onPointerEnter } = useBotAvatarScene(
    uploaded ? undefined : botAvatarScene(background),
    file,
  )
  // A face takes the Bots list's 36px; a Runtime icon a Tasks row's 22px.
  const sidebarSize = face ? 36 : 22
  const box = sidebar ? sidebarSize : size
  const badgeSize = runtimeBadgeSize(box) + 2
  const artworkScale = 1 / 1.18
  // Center the badge on the lower-right arc, including on uploaded circular photos.
  const badgeInset = (box - badgeSize) / 2 - box / Math.sqrt(8)
  const runtime = (
    <AgentProviderIcon provider={provider} style={{ width: '100%', height: '100%' }} />
  )

  return (
    <span
      aria-hidden="true"
      className="relative inline-flex shrink-0 items-center justify-center align-middle"
      style={{ width: box, height: box }}
    >
      {picked ? (
        <>
          {uploaded ? (
            <img
              src={uploaded}
              alt=""
              className="absolute left-0 top-0 rounded-full object-cover"
              style={{ width: box, height: box }}
            />
          ) : (
            <>
              {/* Behind the character, unclipped: a head may break out of the disc. */}
              <span
                data-avatar-background={botAvatarBackground(background)}
                className="absolute left-0 top-0 rounded-full"
                style={{ width: box, height: box, background: tint }}
              >
                {scene}
              </span>
              <BotAvatarImage
                file={file}
                onPointerEnter={onPointerEnter}
                looping={looping || (animated && running)}
                className="absolute left-0 top-0 object-contain"
                style={{ width: box, height: box, scale: artworkScale }}
              />
            </>
          )}
          {showBadge && provider && (
            <AgentRuntimeBadge provider={provider} size={badgeSize} inset={badgeInset} />
          )}
        </>
      ) : (
        <span className="inline-flex size-4">{runtime}</span>
      )}
    </span>
  )
}

/**
 * The runtime disc keeps to about a third of the face, as on the Bots list's 36px faces, so a
 * large face does not wear a speck. Up to 36px it keeps the 9px and 12px it always had.
 */
function runtimeBadgeSize(face: number): number {
  return face <= 24 ? 9 : Math.max(12, Math.round(face / 3))
}

/** Decorative runtime disc on a Bot's face. */
function AgentRuntimeBadge({
  provider,
  size,
  inset,
}: {
  provider: AgentProvider
  size: number
  inset: number
}) {
  return (
    <span
      aria-hidden="true"
      data-runtime-badge=""
      className="absolute flex items-center justify-center rounded-full bg-main p-px text-secondary"
      style={{ width: size, height: size, right: inset, bottom: inset }}
    >
      <AgentProviderIcon provider={provider} style={{ width: '100%', height: '100%' }} />
    </span>
  )
}
