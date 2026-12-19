import { z } from 'zod'

export const trelloId = z.string().regex(/^[a-f0-9]{24}$/iu)
const memberId = z.union([z.literal('me'), trelloId])

export const trelloDate = z.string().datetime({ offset: true })
export const trelloPosition = z.union([
  z.enum(['top', 'bottom']),
  z.number().finite().nonnegative(),
])
export const trelloName = z.string().trim().min(1).max(1024)
export const trelloDescription = z.string().max(16_384)
export const trelloText = z.string().min(1).max(16_384)

export const csv = (allowed: readonly string[]) =>
  z
    .string()
    .max(200)
    .refine((value) => value.split(',').every((field) => allowed.includes(field)))

const boardFields = csv([
  'id',
  'name',
  'desc',
  'closed',
  'url',
  'shortUrl',
  'idOrganization',
]).default('id,name,url,closed')
const listFields = csv(['id', 'name', 'closed', 'idBoard', 'pos']).default(
  'id,name,closed,idBoard,pos',
)
const cardFields = csv([
  'id',
  'name',
  'desc',
  'closed',
  'idBoard',
  'idList',
  'idLabels',
  'idMembers',
  'url',
  'shortUrl',
  'due',
  'pos',
  'dateLastActivity',
]).default('id,name,desc,closed,idBoard,idList,url,due')
const memberFields = csv(['id', 'username', 'fullName', 'url']).default('id,username,fullName')
const labelFields = csv(['id', 'idBoard', 'name', 'color']).default('id,name,color')
const attachmentFields = csv([
  'id',
  'name',
  'url',
  'mimeType',
  'bytes',
  'date',
  'isUpload',
]).default('id,name,url,mimeType,date')
const checklistFields = csv(['id', 'name', 'idBoard', 'idCard', 'pos']).default(
  'id,name,idCard,pos',
)
const checkItemFields = csv(['id', 'name', 'state', 'pos', 'due']).default('id,name,state,pos')

const page = {
  fields: cardFields,
  limit: z.number().int().min(1).max(100).default(100),
  before: z.union([trelloId, trelloDate]).optional(),
}

const checklistQuery = {
  fields: checklistFields,
  checkItems: z.enum(['all', 'none']).default('all'),
  checkItem_fields: checkItemFields,
}

export const TRELLO_READ_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  TRELLO_GET_MEMBERS_BY_ID_MEMBER: z
    .object({
      idMember: memberId,
      fields: csv(['id', 'username', 'fullName', 'url']).default('id,username'),
    })
    .strict(),
  TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER: z
    .object({
      idMember: memberId,
      fields: boardFields,
      filter: z.enum(['all', 'open', 'closed', 'starred']).default('open'),
    })
    .strict(),
  TRELLO_GET_BOARDS_BY_ID_BOARD: z.object({ idBoard: trelloId, fields: boardFields }).strict(),
  TRELLO_GET_BOARDS_LISTS_BY_ID_BOARD: z
    .object({
      idBoard: trelloId,
      fields: listFields,
      filter: z.enum(['all', 'open', 'closed']).default('open'),
    })
    .strict(),
  TRELLO_GET_BOARDS_CARDS_BY_ID_BOARD: z.object({ idBoard: trelloId, ...page }).strict(),
  TRELLO_GET_BOARDS_LABELS_BY_ID_BOARD: z
    .object({
      idBoard: trelloId,
      fields: labelFields,
      limit: z.number().int().min(1).max(100).default(50),
    })
    .strict(),
  TRELLO_GET_BOARDS_MEMBERS_BY_ID_BOARD: z
    .object({ idBoard: trelloId, fields: memberFields })
    .strict(),
  TRELLO_GET_BOARDS_CHECKLISTS_BY_ID_BOARD: z
    .object({ idBoard: trelloId, ...checklistQuery })
    .strict(),
  TRELLO_GET_LISTS_CARDS_BY_ID_LIST: z.object({ idList: trelloId, ...page }).strict(),
  TRELLO_GET_CARDS_BY_ID_CARD: z.object({ idCard: trelloId, fields: cardFields }).strict(),
  TRELLO_GET_CARDS_ACTIONS_BY_ID_CARD: z
    .object({
      idCard: trelloId,
      filter: z.enum(['commentCard', 'updateCard', 'all']).default('commentCard'),
      limit: z.number().int().min(1).max(100).default(50),
      before: z.union([trelloId, trelloDate]).optional(),
    })
    .strict(),
  TRELLO_GET_CARDS_CHECKLISTS_BY_ID_CARD: z
    .object({ idCard: trelloId, ...checklistQuery })
    .strict(),
  TRELLO_GET_CARDS_MEMBERS_BY_ID_CARD: z
    .object({ idCard: trelloId, fields: memberFields })
    .strict(),
  TRELLO_GET_CARDS_ATTACHMENTS_BY_ID_CARD: z
    .object({ idCard: trelloId, fields: attachmentFields })
    .strict(),
  TRELLO_GET_CHECKLISTS_BY_ID_CHECKLIST: z
    .object({ idChecklist: trelloId, ...checklistQuery })
    .strict(),
  TRELLO_GET_SEARCH: z
    .object({
      query: z.string().trim().min(1).max(512),
      modelTypes: csv(['boards', 'cards', 'members']).default('boards,cards'),
      cards_limit: z.number().int().min(1).max(100).default(25),
      boards_limit: z.number().int().min(1).max(100).default(25),
      card_fields: cardFields,
      board_fields: boardFields,
      partial: z.boolean().optional(),
    })
    .strict(),
}
