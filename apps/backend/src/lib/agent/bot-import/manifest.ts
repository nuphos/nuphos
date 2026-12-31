import { z } from 'zod'

export const BUNDLE_LIMITS = {
  uploadBytes: 100_000_000,
  expandedBytes: 500 * 1024 * 1024,
  fileBytes: 25 * 1024 * 1024,
  manifestBytes: 5 * 1024 * 1024,
  entries: 10_000,
  ratio: 100,
} as const

/** What one Bot may carry. Its instructions and prompts are counted with file paths filled in. */
export const BOT_LIMITS = { instructionChars: 8000 } as const

const key = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64)
const name = z.string().trim().min(1).max(120)
const instruction = z.string().max(BOT_LIMITS.instructionChars)
const memory = z.string().trim().min(1).max(500)

export function bundlePath(path: string): boolean {
  const parts = path.split('/')

  return (
    path.length > 0 &&
    path.length <= 512 &&
    !/[\\:]/u.test(path) &&
    !/\p{Cc}/u.test(path) &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..') &&
    !parts.some(
      (part) =>
        /[. ]$/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part),
    ) &&
    !parts.some((part) => /^(?:\.env.*|\.git|node_modules)$/iu.test(part)) &&
    !/(?:private.*key|\.(?:zip|tar|tgz|gz|7z|rar|pem|key))$/iu.test(path)
  )
}

const path = z.string().refine(bundlePath, 'Unsafe bundle path')
const timeZone = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value }).format()

      return true
    } catch {
      return false
    }
  }, 'Invalid IANA time zone')

const schedule = z
  .object({
    key,
    name,
    prompt: instruction.min(1),
    requestedEnabled: z.boolean().default(false),
    timeZone,
    schedule: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('cron'), expression: z.string().min(1).max(200) }).strict(),
      z
        .object({
          kind: z.literal('interval'),
          seconds: z
            .number()
            .int()
            .min(180)
            .max(365 * 86400),
        })
        .strict(),
      // An email or calendar event of the owner's connected account, e.g. `gmail.new_message`.
      // The event is checked on import, so a bundle naming one this server lacks still imports.
      z
        .object({
          kind: z.literal('event'),
          event: z.string().min(1).max(100),
          config: z
            .record(z.string().max(100), z.union([z.string().max(500), z.number()]))
            .optional(),
          payloadFilters: z
            .array(
              z
                .object({
                  path: z.string().min(1).max(200),
                  in: z.array(z.string().min(1).max(500)).max(50).optional(),
                  notIn: z.array(z.string().min(1).max(500)).max(50).optional(),
                })
                .strict(),
            )
            .max(16)
            .optional(),
        })
        .strict(),
    ]),
  })
  .strict()

const manualTask = z
  .object({
    name,
    prompt: instruction,
    /** A sentence to show as it is. */
    reason: z.string().max(1000),
    /** For a client that words the reason itself. One it does not know falls back to `reason`. */
    code: z.string().min(1).max(64).optional(),
    values: z
      .record(z.string().max(64), z.union([z.string().max(200), z.number()]))
      .refine((values) => Object.keys(values).length <= 10, 'At most 10 values')
      .optional(),
  })
  .strict()
const setup = {
  key,
  name,
  instructions: instruction.default(''),
  memories: z.array(memory).max(100).default([]),
  schedules: z.array(schedule).max(64).default([]),
  manualTasks: z.array(manualTask).max(100).default([]),
}

const bot = z
  .object({
    ...setup,
    avatar: path.optional(),
    /** Its first words in the new private chat, posted in its own name. */
    greeting: z.string().trim().min(1).max(2000).optional(),
    skills: z
      .array(
        z
          .object({
            key,
            directory: path,
            version: z
              .string()
              .regex(/^\d+\.\d+\.\d+$/)
              .max(64)
              .optional(),
          })
          .strict(),
      )
      .max(64)
      .default([]),
    files: z
      .array(z.object({ path, destination: path }).strict())
      .max(5000)
      .default([]),
  })
  .strict()

const chat = z
  .object({
    ...setup,
    members: z.array(key).min(1).max(100),
    lead: key.optional(),
  })
  .strict()

/**
 * Every object here is strict, so a server refuses a field it does not know. To change the format:
 * - A new field is optional, and whoever writes the file leaves it out when it is empty. A file
 *   that does not use it still imports on every server that reads this version.
 * - Anything else raises the version: a required field, a new meaning, or a field an older server
 *   must not miss. A server names a version it does not read with `unsupported_bundle_version`.
 */
export const BUNDLE_VERSION = 1

export const botBundleSchema = z
  .object({
    format: z.literal('nuphos-bot-bundle'),
    version: z.literal(BUNDLE_VERSION),
    source: z.discriminatedUnion('application', [
      z
        .object({
          application: z.enum(['grok-bot', 'orca']),
          exportedAt: z.string().datetime({ offset: true }),
        })
        .strict(),
      z
        .object({
          application: z.literal('nuphos-template'),
          templateId: key,
          version: z
            .string()
            .regex(/^\d+\.\d+\.\d+$/)
            .max(64),
        })
        .strict(),
      // A Bot exported by its owner from Nuphos.
      z
        .object({
          application: z.literal('nuphos-bot'),
          exportedAt: z.string().datetime({ offset: true }),
        })
        .strict(),
    ]),
    requirements: z
      .array(
        z
          .object({
            provider: key,
            required: z.boolean(),
            reason: z.string().trim().min(1).max(1000),
          })
          .strict(),
      )
      .max(64)
      .optional(),
    bots: z.array(bot).min(1).max(100),
    chats: z.array(chat).max(100).default([]),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.source.application === 'nuphos-template') {
      if (value.bots.length !== 1 || value.chats.length)
        context.addIssue({
          code: 'custom',
          message: 'Templates contain exactly one Bot and no chats',
        })
      for (const item of value.bots) {
        if (item.memories.length || item.files.length)
          context.addIssue({
            code: 'custom',
            message: 'Templates cannot contain memories or working files',
          })
        if (item.skills.some((skill) => !skill.version))
          context.addIssue({ code: 'custom', message: 'Template skills require a package version' })
      }
    } else if (value.requirements) {
      context.addIssue({ code: 'custom', message: 'Requirements are only supported for templates' })
    }
    if (value.source.application === 'nuphos-bot') {
      if (value.bots.length !== 1 || value.chats.length)
        context.addIssue({
          code: 'custom',
          message: 'Bot exports contain exactly one Bot and no chats',
        })
      if (value.bots.some((item) => item.memories.length || item.files.length || item.greeting))
        context.addIssue({
          code: 'custom',
          message: 'Bot exports cannot contain memories, working files or a greeting',
        })
    }
    // A greeting starts a turn on its own, and an Orca import runs nothing.
    if (value.source.application === 'orca' && value.bots.some((item) => item.greeting))
      context.addIssue({ code: 'custom', message: 'Orca exports cannot contain a greeting' })
    const unique = (keys: string[], label: string) => {
      if (new Set(keys).size !== keys.length)
        context.addIssue({ code: 'custom', message: `Duplicate ${label} key` })
    }

    unique(
      value.bots.map((item) => item.key),
      'Bot',
    )
    unique(
      value.chats.map((item) => item.key),
      'chat',
    )
    const bots = new Set(value.bots.map((item) => item.key))

    for (const item of [...value.bots, ...value.chats]) {
      unique(
        item.schedules.map((routine) => routine.key),
        'schedule',
      )
    }
    for (const item of value.bots) {
      unique(
        item.skills.map((skill) => skill.key),
        'skill',
      )
      unique(
        item.files.map((file) => file.destination.normalize('NFC').toLowerCase()),
        'file',
      )
    }
    for (const item of value.chats) {
      unique(item.members, 'member')
      if (item.members.some((member) => !bots.has(member)))
        context.addIssue({ code: 'custom', message: 'Chat member is not an exported Bot' })
      if (item.lead && !item.members.includes(item.lead))
        context.addIssue({ code: 'custom', message: 'Chat lead is not a member' })
    }
  })

export type BotBundle = z.infer<typeof botBundleSchema>

/**
 * Imported schedules start disabled. Only a Grok Bot export may start them, and only when
 * the importer also asks for it; a new source stays disabled unless it is added here.
 */
export function mayEnableSchedules(manifest: BotBundle): boolean {
  return manifest.source.application === 'grok-bot'
}

export type ImportedBot = BotBundle['bots'][number]
export type ImportedChat = BotBundle['chats'][number]
