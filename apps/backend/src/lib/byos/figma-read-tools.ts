import { z } from 'zod'

// A file or branch key from a figma.com/design/<key>/… URL. Composio also takes
// whole URLs; only keys are accepted so a call names exactly one file.
export const figmaFileKey = z.string().regex(/^[A-Za-z0-9]{10,64}$/u)
// Comma-separated node ids in API form (`12:345`, instance ids `I12:3;4:5`).
export const figmaNodeIds = z
  .string()
  .max(2000)
  .regex(/^[A-Za-z0-9:;-]+(?:,[A-Za-z0-9:;-]+)*$/u)
export const figmaSingleNodeId = z.string().regex(/^[A-Za-z0-9:;-]{1,100}$/u)
const depth = z.number().int().min(1).max(10)
const version = z.string().max(64)

export const figmaCommentId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u)
const numericId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u)
const componentKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u)
const pageCursor = {
  after: z.number().int().min(0).optional(),
  before: z.number().int().min(0).optional(),
  page_size: z.number().int().min(1).max(100).optional(),
}

// 26 curated read tools on pinned Composio Figma toolkit 20261101_00.
export const FIGMA_READ_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  FIGMA_GET_CURRENT_USER: z.object({}).strict(),
  FIGMA_GET_PROJECTS_IN_A_TEAM: z.object({ team_id: numericId }).strict(),
  FIGMA_GET_FILES_IN_A_PROJECT: z
    .object({ project_id: numericId, branch_data: z.boolean().optional() })
    .strict(),
  FIGMA_GET_FILE_METADATA: z.object({ file_key: figmaFileKey }).strict(),
  FIGMA_GET_FILE_JSON: z
    .object({
      file_key: figmaFileKey,
      ids: figmaNodeIds.optional(),
      depth: depth.default(2),
      version: version.optional(),
      branch_data: z.boolean().optional(),
    })
    .strict(),
  FIGMA_GET_FILE_NODES: z
    .object({
      file_key: figmaFileKey,
      ids: figmaNodeIds,
      depth: depth.optional(),
      version: version.optional(),
    })
    .strict(),
  FIGMA_RENDER_IMAGES_OF_FILE_NODES: z
    .object({
      file_key: figmaFileKey,
      ids: figmaNodeIds,
      format: z.enum(['png', 'jpg', 'svg', 'pdf']).default('png'),
      scale: z.number().min(0.01).max(4).optional(),
      version: version.optional(),
    })
    .strict(),
  FIGMA_GET_IMAGE_FILLS: z.object({ file_key: figmaFileKey }).strict(),
  FIGMA_GET_VERSIONS_OF_A_FILE: z.object({ file_key: figmaFileKey, ...pageCursor }).strict(),
  FIGMA_GET_COMMENTS_IN_A_FILE: z
    .object({ file_key: figmaFileKey, as_md: z.boolean().default(true) })
    .strict(),
  FIGMA_GET_REACTIONS_FOR_A_COMMENT: z
    .object({
      file_key: figmaFileKey,
      comment_id: figmaCommentId,
      cursor: z.string().max(256).optional(),
    })
    .strict(),
  FIGMA_GET_FILE_COMPONENTS: z.object({ file_key: figmaFileKey }).strict(),
  FIGMA_GET_FILE_COMPONENT_SETS: z.object({ file_key: figmaFileKey }).strict(),
  FIGMA_GET_FILE_STYLES: z.object({ file_key: figmaFileKey }).strict(),
  FIGMA_GET_TEAM_COMPONENTS: z.object({ team_id: numericId, ...pageCursor }).strict(),
  FIGMA_GET_TEAM_COMPONENT_SETS: z.object({ team_id: numericId, ...pageCursor }).strict(),
  FIGMA_GET_TEAM_STYLES: z.object({ team_id: numericId, ...pageCursor }).strict(),
  FIGMA_GET_COMPONENT: z.object({ file_key: figmaFileKey, node_id: figmaSingleNodeId }).strict(),
  FIGMA_GET_COMPONENT2: z.object({ key: componentKey }).strict(),
  FIGMA_GET_COMPONENT_SET: z.object({ key: componentKey }).strict(),
  FIGMA_GET_STYLE: z.object({ key: componentKey }).strict(),
  FIGMA_GET_DEV_RESOURCES: z
    .object({ file_key: figmaFileKey, node_ids: figmaNodeIds.optional() })
    .strict(),
  FIGMA_GET_LOCAL_VARIABLES: z.object({ file_key: figmaFileKey }).strict(),
  FIGMA_GET_PUBLISHED_VARIABLES: z.object({ file_key: figmaFileKey }).strict(),
  FIGMA_EXTRACT_DESIGN_TOKENS: z
    .object({
      file_key: figmaFileKey,
      include_variables: z.boolean().optional(),
      extract_from_nodes: z.boolean().optional(),
      include_local_styles: z.boolean().optional(),
    })
    .strict(),
  FIGMA_EXTRACT_PROTOTYPE_INTERACTIONS: z
    .object({
      file_key: figmaFileKey,
      analyze_components: z.boolean().optional(),
      include_animations: z.boolean().optional(),
    })
    .strict(),
}
