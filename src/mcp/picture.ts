// A picture in a tool's result: `image: { mimeType: "image/…", base64 }` at its top level (a rendered share card).

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The picture as an MCP image block, so that a model sees it, and the result without its bytes: they are no text, and a
 * model that reads text only (the agent runtime) gets nothing from them.
 */
export function pictureOf(result: unknown): { result: unknown; image: { type: 'image'; data: string; mimeType: string } | null } {
  const img = isObj(result) && isObj(result.image) ? result.image : null
  if (!img || typeof img.base64 !== 'string' || typeof img.mimeType !== 'string' || !img.mimeType.startsWith('image/')) return { result, image: null }
  const { base64, ...rest } = img
  return { result: { ...(result as Record<string, unknown>), image: rest }, image: { type: 'image', data: base64, mimeType: img.mimeType } }
}
