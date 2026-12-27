// Tags were removed (migration 0027), but mobile bundles from before the
// removal still read `task.tags` and `stats.tagTime` without a fallback.
// An installed app can run its old bundle for a while after a deploy (OTA
// updates apply on a later launch), so REST responses keep both fields,
// always empty. Safe to delete once no pre-removal build is in use.

type Json = unknown

// A Task (or a history snapshot of one): the only objects with both.
const isTaskLike = (v: Record<string, unknown>) =>
  Array.isArray(v.subtasks) && typeof v.timeFrame === 'number'

export function withLegacyTags(value: Json): Json {
  if (Array.isArray(value)) return value.map(withLegacyTags)
  if (value === null || typeof value !== 'object') return value
  const obj = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) out[k] = withLegacyTags(v)
  if (isTaskLike(obj) && !('tags' in obj)) out.tags = []
  return out
}

// Re-serializes a JSON response with the legacy fields filled in. Any
// other response passes through untouched.
export async function legacyTagsResponse(res: Response): Promise<Response> {
  const type = res.headers.get('content-type') ?? ''
  if (!res.ok || !type.includes('application/json')) return res
  const text = await res.text()
  let body: Json
  try {
    body = JSON.parse(text)
  } catch {
    return new Response(text, res)
  }
  const headers = new Headers(res.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify(withLegacyTags(body)), {
    status: res.status,
    statusText: res.statusText,
    headers,
  })
}
