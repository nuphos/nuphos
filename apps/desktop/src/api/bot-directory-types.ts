/** A Bot in the team directory; `public` Bots may be brought into any teammate's chat. */
export type TeamDirectoryBot = { sessionId: string; name: string; avatar: string; public: boolean }

export type TeamDirectoryMember = {
  id: string
  name: string
  email: string
  avatarURL: string
  bots: TeamDirectoryBot[]
}

/** A Board pinned to a Bot's details, as its readers see it. */
export type BotPinnedBoard = { id: string; title: string }

/** A chat a teammate brought a Bot into without its owner, as the owner's audit list shows it. */
export type BotGuestChat = {
  sessionId: string
  group: boolean
  title: string
  user: { id: string; name: string; email: string; avatarURL: string }
  lastActiveAt: string
  archived: boolean
  /** Opened by a Bot with a teammate's Bot alone. */
  botToBot: boolean
  /** The Bots in it, by name. */
  bots: string[]
  /** Opened by this Bot's owner's own Bot, which the owner reads whole. */
  own: boolean
}

export type BotGuestMessage = {
  index: number
  /**
   * `avatarURL` is a person's photo; `avatar` and `avatarBackground` a Bot's face and tint.
   * A backend from before #7293 sends none of them.
   */
  sender: {
    type: string
    id: string
    name: string
    avatarURL?: string
    avatar?: string
    avatarBackground?: string
  } | null
  sentAt: string | null
  text: string
}
