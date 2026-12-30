// Why an offline Bot cannot reply, as one sentence in the viewer's language, and the one thing
// they can do about it (#7214). Every client shows this text as is, so a reason is added or
// reworded here once instead of in each app and locale.
import type { BotOfflineReason, BotPresence } from './bot-presence'

/** What the viewer can do: only the Bot's owner signs it in or moves it to another runtime. */
export type BotOfflineAction = 'sign_in' | 'switch_runtime' | 'none'

export type ExplainedBotPresence =
  | Exclude<BotPresence, { state: 'offline' }>
  | (Extract<BotPresence, { state: 'offline' }> & { message: string; action: BotOfflineAction })

export const PRESENCE_LOCALES = [
  'en',
  'zh-TW',
  'zh-CN',
  'ja',
  'ko',
  'th',
  'id',
  'es',
  'fr',
] as const

export type PresenceLocale = (typeof PRESENCE_LOCALES)[number]

const MESSAGES: Record<PresenceLocale, Record<BotOfflineReason, string>> = {
  en: {
    computer_offline: 'The computer this Bot runs on is asleep or disconnected.',
    agent_unavailable:
      'The computer this Bot runs on is connected, but its agent is not available there.',
    sign_in_required: 'This Bot is signed out on its computer.',
    usage_limit: 'This Bot ran out of usage.',
    runtime_deleted: 'This Bot’s runtime was deleted.',
    runtime_disabled: 'This Bot’s runtime was turned off.',
    owner_removed: 'This Bot’s owner left the team.',
  },
  'zh-TW': {
    computer_offline: '這個 Bot 所在的電腦已休眠或中斷連線。',
    agent_unavailable: '這個 Bot 所在的電腦已連線，但上面的 Agent 無法使用。',
    sign_in_required: '這個 Bot 在它的電腦上已登出。',
    usage_limit: '這個 Bot 的用量已用完。',
    runtime_deleted: '這個 Bot 的執行環境已被刪除。',
    runtime_disabled: '這個 Bot 的執行環境已被停用。',
    owner_removed: '這個 Bot 的擁有者已離開團隊。',
  },
  'zh-CN': {
    computer_offline: '这个 Bot 所在的电脑已休眠或断开连接。',
    agent_unavailable: '这个 Bot 所在的电脑已连接，但上面的 Agent 无法使用。',
    sign_in_required: '这个 Bot 在它的电脑上已退出登录。',
    usage_limit: '这个 Bot 的用量已用完。',
    runtime_deleted: '这个 Bot 的运行环境已被删除。',
    runtime_disabled: '这个 Bot 的运行环境已被停用。',
    owner_removed: '这个 Bot 的所有者已离开团队。',
  },
  ja: {
    computer_offline: 'この Bot が動作しているコンピューターがスリープ中か、接続が切れています。',
    agent_unavailable:
      'この Bot が動作しているコンピューターは接続されていますが、エージェントを利用できません。',
    sign_in_required: 'この Bot はコンピューター上でサインアウトしています。',
    usage_limit: 'この Bot は使用量の上限に達しました。',
    runtime_deleted: 'この Bot のランタイムは削除されました。',
    runtime_disabled: 'この Bot のランタイムは無効になっています。',
    owner_removed: 'この Bot のオーナーはチームを離れました。',
  },
  ko: {
    computer_offline: '이 Bot이 실행되는 컴퓨터가 절전 모드이거나 연결이 끊겼습니다.',
    agent_unavailable: '이 Bot이 실행되는 컴퓨터는 연결되어 있지만 에이전트를 사용할 수 없습니다.',
    sign_in_required: '이 Bot이 컴퓨터에서 로그아웃되었습니다.',
    usage_limit: '이 Bot의 사용량이 소진되었습니다.',
    runtime_deleted: '이 Bot의 런타임이 삭제되었습니다.',
    runtime_disabled: '이 Bot의 런타임이 비활성화되었습니다.',
    owner_removed: '이 Bot의 소유자가 팀을 떠났습니다.',
  },
  th: {
    computer_offline: 'คอมพิวเตอร์ที่ Bot นี้ทำงานอยู่กำลังพักเครื่องหรือขาดการเชื่อมต่อ',
    agent_unavailable:
      'คอมพิวเตอร์ที่ Bot นี้ทำงานอยู่เชื่อมต่ออยู่ แต่เอเจนต์บนเครื่องใช้งานไม่ได้',
    sign_in_required: 'Bot นี้ออกจากระบบบนคอมพิวเตอร์ของตัวเองแล้ว',
    usage_limit: 'Bot นี้ใช้งานครบโควตาแล้ว',
    runtime_deleted: 'รันไทม์ของ Bot นี้ถูกลบแล้ว',
    runtime_disabled: 'รันไทม์ของ Bot นี้ถูกปิดใช้งานแล้ว',
    owner_removed: 'เจ้าของ Bot นี้ออกจากทีมแล้ว',
  },
  id: {
    computer_offline: 'Komputer tempat Bot ini berjalan sedang tidur atau terputus.',
    agent_unavailable:
      'Komputer tempat Bot ini berjalan tersambung, tetapi agennya tidak tersedia di sana.',
    sign_in_required: 'Bot ini sudah keluar di komputernya.',
    usage_limit: 'Kuota Bot ini habis.',
    runtime_deleted: 'Runtime Bot ini telah dihapus.',
    runtime_disabled: 'Runtime Bot ini telah dinonaktifkan.',
    owner_removed: 'Pemilik Bot ini telah keluar dari tim.',
  },
  es: {
    computer_offline: 'El ordenador donde se ejecuta este Bot está en reposo o desconectado.',
    agent_unavailable:
      'El ordenador donde se ejecuta este Bot está conectado, pero su agente no está disponible.',
    sign_in_required: 'Este Bot cerró sesión en su ordenador.',
    usage_limit: 'Este Bot se quedó sin uso disponible.',
    runtime_deleted: 'El entorno de ejecución de este Bot se eliminó.',
    runtime_disabled: 'El entorno de ejecución de este Bot se desactivó.',
    owner_removed: 'El propietario de este Bot dejó el equipo.',
  },
  fr: {
    computer_offline: 'L’ordinateur sur lequel tourne ce Bot est en veille ou déconnecté.',
    agent_unavailable:
      'L’ordinateur sur lequel tourne ce Bot est connecté, mais son agent n’y est pas disponible.',
    sign_in_required: 'Ce Bot est déconnecté de son ordinateur.',
    usage_limit: 'Ce Bot a épuisé son quota.',
    runtime_deleted: 'L’environnement d’exécution de ce Bot a été supprimé.',
    runtime_disabled: 'L’environnement d’exécution de ce Bot a été désactivé.',
    owner_removed: 'Le propriétaire de ce Bot a quitté l’équipe.',
  },
}

function matchLocale(tag: string): PresenceLocale | undefined {
  const lower = tag.trim().toLowerCase()

  if (lower.startsWith('zh')) return /-(tw|hk|mo|hant)\b/.test(lower) ? 'zh-TW' : 'zh-CN'
  const base = lower.split('-')[0]

  // Android's own `Locale` still names Indonesian by its old code.
  if (base === 'in') return 'id'

  return PRESENCE_LOCALES.find((locale) => locale === base)
}

/** The first supported language an `Accept-Language` header asks for, else English. */
export function presenceLocale(acceptLanguage: string | undefined): PresenceLocale {
  const tags = (acceptLanguage ?? '')
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.split(';')
      const q = params.map((param) => /^\s*q=([\d.]+)\s*$/.exec(param)?.[1]).find(Boolean)

      return { tag, q: q === undefined ? 1 : Number(q), index }
    })
    .filter(({ tag, q }) => tag.trim() && q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)

  for (const { tag } of tags) {
    const match = matchLocale(tag)

    if (match) return match
  }

  return 'en'
}

function offlineAction(reason: BotOfflineReason, owner: boolean): BotOfflineAction {
  if (!owner) return 'none'
  if (reason === 'sign_in_required') return 'sign_in'
  // Moving a Bot that ran out of usage to another runtime lets it reply again.
  if (reason === 'owner_removed') return 'none'

  return 'switch_runtime'
}

/**
 * The presence as a viewer sees it. `reason` stays for clients released before `message`, which
 * still word it themselves.
 */
export function explainPresence(
  presence: BotPresence,
  viewer: { owner: boolean; locale: PresenceLocale },
): ExplainedBotPresence {
  if (presence.state !== 'offline') return presence

  return {
    ...presence,
    message: MESSAGES[viewer.locale][presence.reason],
    action: offlineAction(presence.reason, viewer.owner),
  }
}
