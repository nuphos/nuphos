export type CuaElicitation = { message: string; meta: Record<string, unknown> }

export type CuaToolResult = { content: unknown[]; isError?: boolean }

export const failed = (text: string): CuaToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
})

/** Below the tunnel's 8 MiB frame payload, leaving room for its JSON escaping. */
export const CUA_RESULT_MAX_CHARS = 6 * 1024 * 1024

/** A result too large for one frame keeps its text and explains the dropped images. */
export function fitFrame(result: CuaToolResult): CuaToolResult {
  const size = JSON.stringify(result).length

  if (size <= CUA_RESULT_MAX_CHARS) return result
  const text = result.content.filter((part) => (part as { type?: string }).type !== 'image')
  const images = result.content.length - text.length

  if (JSON.stringify(text).length > CUA_RESULT_MAX_CHARS)
    return failed('The result was too large to send. Read a smaller part of the UI.')

  return {
    ...result,
    content: [
      ...text,
      {
        type: 'text',
        text: `The result was ${(size / 1024 / 1024).toFixed(1)} MB, too large to send, so its ${images} screenshot(s) were dropped. Take fewer screenshots per call, or capture a single window or a smaller region.`,
      },
    ],
  }
}
