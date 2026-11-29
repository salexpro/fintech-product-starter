import 'server-only'

/**
 * Reads a request body as UTF-8 text and counts its bytes as they
 * arrive. Once the body passes `limit` bytes it stops reading and
 * returns null, so an oversized body is never held in memory.
 *
 * Checking Content-Length first is still worth it, as a fast answer,
 * but it is not enough: a chunked body sends no length at all.
 */
export async function readBodyText(
  request: Request,
  limit: number
): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}
