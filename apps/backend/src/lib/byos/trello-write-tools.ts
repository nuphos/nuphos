import { z } from 'zod'

import {
  trelloDate,
  trelloDescription,
  trelloId,
  trelloName,
  trelloPosition,
  trelloText,
} from './trello-read-tools'

const optionalLabelName = z.string().max(1024)
const labelColor = z.enum([
  'yellow',
  'purple',
  'blue',
  'red',
  'green',
  'orange',
  'black',
  'sky',
  'pink',
  'lime',
  'null',
])

const idCsv = z
  .string()
  .max(1300)
  .refine(
    (value) =>
      value === '' ||
      (value.split(',').length <= 50 &&
        value.split(',').every((item) => trelloId.safeParse(item).success)),
  )

const PRIVATE_IPV4_RANGES: readonly ((a: number, b: number) => boolean)[] = [
  (a) => a === 0 || a === 10 || a === 127,
  (a, b) => a === 169 && b === 254,
  (a, b) => a === 172 && b >= 16 && b <= 31,
  (a, b) => a === 192 && b === 168,
  (a, b) => a === 100 && b >= 64 && b <= 127,
]

function isPrivateHost(host: string): boolean {
  if (!host || host === 'localhost' || host === '::1') return true
  if (host.endsWith('.local') || host.endsWith('.internal')) return true
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)

  if (!ipv4) return false
  const a = Number(ipv4[1])
  const b = Number(ipv4[2])

  return PRIVATE_IPV4_RANGES.some((match) => match(a, b))
}

function isPublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)

    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '')

    return !isPrivateHost(host)
  } catch {
    return false
  }
}

const publicHttpsUrl = z.string().max(2048).refine(isPublicHttpsUrl)

const cardChanges = {
  name: trelloName.optional(),
  desc: trelloDescription.optional(),
  closed: z.boolean().optional(),
  due: trelloDate.optional(),
  pos: trelloPosition.optional(),
  idList: trelloId.optional(),
  idLabels: idCsv.optional(),
  idMembers: idCsv.optional(),
}

// Excludes tokens, webhooks, Power-Ups/plugins, board deletion, board visibility/permission
// changes, and board/organization membership management.
export const TRELLO_WRITE_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  TRELLO_ADD_BOARDS: z
    .object({
      name: trelloName,
      desc: trelloDescription.optional(),
      idOrganization: trelloId.optional(),
    })
    .strict(),
  TRELLO_UPDATE_BOARDS_BY_ID_BOARD: z
    .object({
      idBoard: trelloId,
      name: trelloName.optional(),
      desc: trelloDescription.optional(),
      closed: z.boolean().optional(),
    })
    .strict(),
  TRELLO_ADD_LISTS: z
    .object({ name: trelloName, idBoard: trelloId, pos: trelloPosition.optional() })
    .strict(),
  TRELLO_UPDATE_LISTS_BY_ID_LIST: z
    .object({
      idList: trelloId,
      name: trelloName.optional(),
      closed: z.boolean().optional(),
      pos: trelloPosition.optional(),
    })
    .strict(),
  TRELLO_ADD_CARDS: z
    .object({
      name: trelloName,
      idList: trelloId,
      desc: trelloDescription.optional(),
      due: trelloDate.optional(),
      pos: trelloPosition.optional(),
      idLabels: idCsv.optional(),
      idMembers: idCsv.optional(),
    })
    .strict(),
  TRELLO_UPDATE_CARDS_BY_ID_CARD: z.object({ idCard: trelloId, ...cardChanges }).strict(),
  TRELLO_UPDATE_CARDS_ID_LIST_BY_ID_CARD: z.object({ idCard: trelloId, value: trelloId }).strict(),
  TRELLO_DELETE_CARDS_BY_ID_CARD: z.object({ idCard: trelloId }).strict(),
  TRELLO_ADD_CARDS_ACTIONS_COMMENTS_BY_ID_CARD: z
    .object({ idCard: trelloId, text: trelloText })
    .strict(),
  TRELLO_UPDATE_CARDS_ACTIONS_COMMENTS_BY_ID_CARD_BY_ID_ACTION: z
    .object({ idCard: trelloId, idAction: trelloId, text: trelloText })
    .strict(),
  TRELLO_UPDATE_CARDS_ID_MEMBERS_BY_ID_CARD: z.object({ idCard: trelloId, value: idCsv }).strict(),
  TRELLO_ADD_LABELS: z
    .object({ idBoard: trelloId, name: optionalLabelName, color: labelColor.optional() })
    .strict(),
  TRELLO_UPDATE_LABELS_BY_ID_LABEL: z
    .object({
      idLabel: trelloId,
      name: optionalLabelName.optional(),
      color: labelColor.optional(),
    })
    .strict(),
  TRELLO_DELETE_LABELS_BY_ID_LABEL: z.object({ idLabel: trelloId }).strict(),
  TRELLO_ADD_CARDS_ID_LABELS_BY_ID_CARD: z.object({ idCard: trelloId, value: trelloId }).strict(),
  TRELLO_REMOVE_LABEL_FROM_CARD: z.object({ idCard: trelloId, idLabel: trelloId }).strict(),
  TRELLO_ADD_CARDS_CHECKLISTS_BY_ID_CARD: z
    .object({ idCard: trelloId, name: trelloName, idChecklistSource: trelloId.optional() })
    .strict(),
  TRELLO_UPDATE_CHECKLISTS_BY_ID_CHECKLIST: z
    .object({
      idChecklist: trelloId,
      name: trelloName.optional(),
      pos: trelloPosition.optional(),
    })
    .strict(),
  TRELLO_DELETE_CARD_CHECKLIST: z.object({ idCard: trelloId, idChecklist: trelloId }).strict(),
  TRELLO_ADD_CHECKLISTS_CHECK_ITEMS_BY_ID_CHECKLIST: z
    .object({
      idChecklist: trelloId,
      name: trelloName,
      pos: trelloPosition.optional(),
      checked: z.boolean().optional(),
    })
    .strict(),
  TRELLO_UPDATE_CHECKLIST_ITEM_BY_IDS: z
    .object({
      idCard: trelloId,
      idChecklistCurrent: trelloId,
      idCheckItem: trelloId,
      name: trelloName.optional(),
      state: z.enum(['complete', 'incomplete']).optional(),
      pos: trelloPosition.optional(),
    })
    .strict(),
  TRELLO_DELETE_CHECKLIST_ITEM: z.object({ idChecklist: trelloId, idCheckItem: trelloId }).strict(),
  TRELLO_ADD_CARDS_ATTACHMENTS_BY_ID_CARD: z
    .object({ idCard: trelloId, url: publicHttpsUrl, name: trelloName.optional() })
    .strict(),
  TRELLO_DELETE_CARD_ATTACHMENT: z.object({ idCard: trelloId, idAttachment: trelloId }).strict(),
}
