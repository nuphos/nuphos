import { BlockList, isIP } from 'node:net'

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

const PRIVATE_IPS = new BlockList()

PRIVATE_IPS.addSubnet('0.0.0.0', 8, 'ipv4')
PRIVATE_IPS.addSubnet('10.0.0.0', 8, 'ipv4')
PRIVATE_IPS.addSubnet('100.64.0.0', 10, 'ipv4')
PRIVATE_IPS.addSubnet('127.0.0.0', 8, 'ipv4')
PRIVATE_IPS.addSubnet('169.254.0.0', 16, 'ipv4')
PRIVATE_IPS.addSubnet('172.16.0.0', 12, 'ipv4')
PRIVATE_IPS.addSubnet('192.0.0.0', 24, 'ipv4')
PRIVATE_IPS.addSubnet('192.168.0.0', 16, 'ipv4')
PRIVATE_IPS.addSubnet('198.18.0.0', 15, 'ipv4')
PRIVATE_IPS.addAddress('::', 'ipv6')
PRIVATE_IPS.addAddress('::1', 'ipv6')
PRIVATE_IPS.addSubnet('fc00::', 7, 'ipv6')
PRIVATE_IPS.addSubnet('fe80::', 10, 'ipv6')

function isPublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)

    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '')

    if (!host) return false
    const ipVersion = isIP(host)

    if (ipVersion) return !PRIVATE_IPS.check(host, ipVersion === 4 ? 'ipv4' : 'ipv6')
    let name = host

    while (name.endsWith('.')) name = name.slice(0, -1)

    return Boolean(
      name && name !== 'localhost' && !name.endsWith('.local') && !name.endsWith('.internal'),
    )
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
