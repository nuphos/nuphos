import { LOCAL_RUNTIME_NAMES, LOCAL_WORDS } from './starter-greeting-local.ts'

import type { LocalWords } from './starter-greeting-local.ts'

type Words = {
  /** How names are listed: between all but the last two, between two, and before the last of three or more. */
  list: [string, string, string]
  introduction: string
  trial: string
  none: string
  /** Added after the invitation when a picked tool is the member's own Google account. */
  google: string
  one: (name: string) => string
  picked: (names: string) => string
}

/**
 * The starter Bot's first message: iOS's wording (NubieOnboardingImport.swift),
 * except that on Desktop the trial line also offers the computer the user is on.
 */
const WORDS: Record<string, Words> = {
  en: {
    list: [', ', ' and ', ', and '],
    introduction:
      'Welcome! This is your first computer from Nuphos, running in the cloud. It comes with free AI trial credit, so you can give me a small task and see what a Bot can do.',
    trial:
      'This computer is yours to try for now. When you want to keep going, I can help you connect your own AI subscription, or use the one you’re on right now.',
    none: 'What would you like to try first?',
    google: ' Google tools sign in with your own Google account.',
    one: (name) =>
      `You picked ${name}. Click Connect ${name} below to try a small task with your trial credit.`,
    picked: (names) =>
      `You picked ${names}. Pick a tool below to connect it and try a small task with your trial credit.`,
  },
  'zh-TW': {
    list: ['、', ' 和 ', ' 和 '],
    introduction:
      '歡迎！這是 Nuphos 送你的第一台雲端電腦。它附有免費 AI 試用額度，讓你先交給我一件小事，看看 Bot 能怎麼幫你。',
    trial:
      '這台雲端電腦是暫時給你試用的。等你想繼續使用，我可以帶你連接自己的 AI 訂閱，或直接使用你現在這台電腦。',
    none: '想先試哪件小事？',
    google: 'Google 的工具會用你自己的 Google 帳號登入。',
    one: (name) => `你剛才選了 ${name}。點下方的「連接 ${name}」，就能用試用額度跑一個小任務。`,
    picked: (names) => `你剛才選了 ${names}。選下方想連接的工具，就能用試用額度跑一個小任務。`,
  },
  'zh-CN': {
    list: ['、', ' 和 ', ' 和 '],
    introduction:
      '欢迎！这是 Nuphos 送你的第一台云端电脑。它附有免费 AI 试用额度，让你先交给我一件小事，看看 Bot 能怎么帮你。',
    trial:
      '这台云端电脑是暂时给你试用的。等你想继续使用，我可以帮你连接自己的 AI 订阅，或直接使用你现在这台电脑。',
    none: '想先试哪件小事？',
    google: 'Google 的工具会用你自己的 Google 账号登录。',
    one: (name) => `你刚才选了 ${name}。点下方的“连接 ${name}”，就能用试用额度跑一个小任务。`,
    picked: (names) => `你刚才选了 ${names}。选下方想连接的工具，就能用试用额度跑一个小任务。`,
  },
  ja: {
    list: ['、', ' と ', ' と '],
    introduction:
      'ようこそ！これは Nuphos からあなたへの最初のコンピュータで、クラウド上で動いています。無料の AI 試用クレジットが付いているので、まずは小さな作業を任せて、Bot に何ができるか試してみてください。',
    trial:
      'このコンピュータはお試し用です。続けて使いたくなったら、ご自身の AI サブスクリプションをつなぐか、いまお使いのコンピュータを使えるようにお手伝いします。',
    none: 'まず何を試してみますか？',
    google: 'Google のツールは、ご自身の Google アカウントでログインします。',
    one: (name) =>
      `${name} を選びましたね。下の「${name} を接続」をクリックすると、試用クレジットで小さな作業を試せます。`,
    picked: (names) =>
      `${names} を選びましたね。下から接続したいツールを選ぶと、試用クレジットで小さな作業を試せます。`,
  },
  ko: {
    list: [', ', ' 및 ', ' 및 '],
    introduction:
      '환영합니다! Nuphos가 드리는 첫 컴퓨터로, 클라우드에서 실행돼요. 무료 AI 체험 크레딧이 있으니 작은 일을 하나 맡겨 보고 Bot이 무엇을 할 수 있는지 확인해 보세요.',
    trial:
      '이 컴퓨터는 체험용이에요. 계속 사용하고 싶을 때 내 AI 구독을 연결하거나, 지금 쓰고 있는 이 컴퓨터를 사용하도록 도와드릴게요.',
    none: '먼저 어떤 일을 해 볼까요?',
    google: ' Google 도구는 본인의 Google 계정으로 로그인해요.',
    one: (name) =>
      `${name}을(를) 고르셨네요. 아래 "${name} 연결"을 클릭하면 체험 크레딧으로 작은 작업을 해 볼 수 있어요.`,
    picked: (names) =>
      `${names}을(를) 고르셨네요. 아래에서 연결할 도구를 고르면 체험 크레딧으로 작은 작업을 해 볼 수 있어요.`,
  },
  th: {
    list: [', ', ' และ ', ' และ '],
    introduction:
      'ยินดีต้อนรับ! นี่คือคอมพิวเตอร์เครื่องแรกที่ Nuphos มอบให้คุณ ทำงานอยู่บนคลาวด์ พร้อมเครดิตทดลองใช้ AI ฟรี ลองมอบงานเล็ก ๆ ให้ฉันสักงาน แล้วดูว่า Bot ช่วยอะไรคุณได้บ้าง',
    trial:
      'คอมพิวเตอร์เครื่องนี้ให้คุณทดลองใช้ชั่วคราว เมื่ออยากใช้งานต่อ ฉันช่วยเชื่อมต่อการสมัครสมาชิก AI ของคุณเอง หรือใช้คอมพิวเตอร์เครื่องที่คุณใช้อยู่ตอนนี้ได้',
    none: 'อยากลองงานไหนก่อนดี?',
    google: ' เครื่องมือของ Google จะลงชื่อเข้าใช้ด้วยบัญชี Google ของคุณเอง',
    one: (name) =>
      `คุณเลือก ${name} คลิก "เชื่อมต่อ ${name}" ด้านล่าง แล้วลองงานเล็ก ๆ ด้วยเครดิตทดลองได้เลย`,
    picked: (names) =>
      `คุณเลือก ${names} เลือกเครื่องมือที่อยากเชื่อมต่อด้านล่าง แล้วลองงานเล็ก ๆ ด้วยเครดิตทดลองได้เลย`,
  },
  id: {
    list: [', ', ' dan ', ', dan '],
    introduction:
      'Selamat datang! Ini komputer pertama Anda dari Nuphos, yang berjalan di cloud. Komputer ini dilengkapi kredit uji coba AI gratis, jadi Anda bisa memberi saya satu tugas kecil dan melihat apa yang bisa dilakukan Bot.',
    trial:
      'Komputer ini untuk dicoba dulu. Saat Anda ingin lanjut, saya bisa membantu menghubungkan langganan AI Anda sendiri, atau memakai komputer yang sedang Anda gunakan sekarang.',
    none: 'Apa yang ingin Anda coba dulu?',
    google: ' Alat Google masuk dengan akun Google Anda sendiri.',
    one: (name) =>
      `Anda memilih ${name}. Klik Hubungkan ${name} di bawah untuk mencoba tugas kecil dengan kredit uji coba Anda.`,
    picked: (names) =>
      `Anda memilih ${names}. Pilih alat di bawah untuk menghubungkannya dan coba tugas kecil dengan kredit uji coba Anda.`,
  },
  es: {
    list: [', ', ' y ', ' y '],
    introduction:
      '¡Te damos la bienvenida! Esta es tu primera computadora de Nuphos, que funciona en la nube. Incluye crédito de prueba de IA gratis, así que puedes darme una tarea pequeña y ver lo que puede hacer un Bot.',
    trial:
      'Esta computadora es para que la pruebes por ahora. Cuando quieras seguir, te ayudo a conectar tu propia suscripción de IA o a usar la computadora que estás usando ahora.',
    none: '¿Qué te gustaría probar primero?',
    google: ' Las herramientas de Google inician sesión con tu propia cuenta de Google.',
    one: (name) =>
      `Has elegido ${name}. Haz clic en Conectar ${name} abajo para probar una tarea pequeña con tu crédito de prueba.`,
    picked: (names) =>
      `Has elegido ${names}. Elige abajo una herramienta para conectarla y prueba una tarea pequeña con tu crédito de prueba.`,
  },
  fr: {
    list: [', ', ' et ', ' et '],
    introduction:
      'Bienvenue ! Voici votre premier ordinateur fourni par Nuphos, dans le cloud. Il inclut des crédits d’essai IA gratuits : confiez-moi une petite tâche pour voir ce qu’un Bot sait faire.',
    trial:
      'Cet ordinateur est à vous pour l’essayer. Quand vous voudrez continuer, je vous aiderai à connecter votre propre abonnement IA ou à utiliser l’ordinateur sur lequel vous êtes en ce moment.',
    none: 'Que voulez-vous essayer en premier ?',
    google: ' Les outils Google se connectent avec votre propre compte Google.',
    one: (name) =>
      `Vous avez choisi ${name}. Cliquez sur Connecter ${name} ci-dessous pour essayer une petite tâche avec vos crédits d’essai.`,
    picked: (names) =>
      `Vous avez choisi ${names}. Choisissez un outil ci-dessous pour le connecter et essayez une petite tâche avec vos crédits d’essai.`,
  },
}

/** The tools that sign in to the member's own Google account rather than a team connector. */
const GOOGLE_TOOLS = new Set([
  'Gmail',
  'Google Drive',
  'Google Calendar',
  'Google Sheets',
  'Google Docs',
  'Google Slides',
])

/** "A and B", "A, B, and C": every name is a tool with a Connect button below (connectableTools). */
function listNames(names: readonly string[], [between, two, last]: Words['list']) {
  if (names.length < 3) return names.join(two)

  return `${names.slice(0, -1).join(between)}${last}${names[names.length - 1]}`
}

/** What to do first: ask when nothing was picked, else point at the picked tools' Connect buttons. */
function invite(connectors: readonly string[], words: Words, local: LocalWords | null) {
  if (!connectors.length) return words.none
  const google = connectors.some((name) => GOOGLE_TOOLS.has(name)) ? words.google : ''

  if (connectors.length > 1)
    return (local?.picked ?? words.picked)(listNames(connectors, words.list)) + google

  return (local?.one ?? words.one)(connectors[0]) + google
}

/**
 * The trial wording for a Bot on the free computer (OpenCode); the own-computer
 * wording, naming its runtime, for one on this computer's Claude Code or Codex.
 */
export function starterGreeting(
  locale: string,
  connectors: readonly string[],
  agentRuntime: string,
) {
  const words = WORDS[locale] ?? WORDS.en
  const runtime = LOCAL_RUNTIME_NAMES[agentRuntime]
  const local = runtime ? (LOCAL_WORDS[locale] ?? LOCAL_WORDS.en) : null
  const invitation = invite(connectors, words, local)
  const opening =
    local && runtime
      ? [local.introduction(runtime), local.usage(runtime)]
      : [words.introduction, words.trial]

  return [...opening, invitation].join('\n\n')
}
