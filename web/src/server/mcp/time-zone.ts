import { DAY_MS } from '@dtn/shared/time'
import { MAX_TZ_OFFSET_MIN } from '../lib/validate'

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

// Minutes west of UTC (Date#getTimezoneOffset convention, which the server lib expects) for an IANA zone at `now`.
export function tzOffsetMinFor(
  timeZone: string | undefined,
  now: Date = new Date(),
): number {
  if (!timeZone || !isValidTimeZone(timeZone)) return 0
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(now)
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0)
  const wallAsUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
  )
  const nowMinute = Math.floor(now.getTime() / 60000) * 60000
  const offset = Math.round((nowMinute - wallAsUtc) / 60000)
  return Math.abs(offset) > MAX_TZ_OFFSET_MIN ? 0 : offset
}

// The UTC instant a calendar day starts in `timeZone`, using the offset in
// force on that day rather than today's. `month` is 1-12; `day` may overflow
// (day 0 is the last day of the previous month).
export function zonedDayStart(
  timeZone: string,
  year: number,
  month: number,
  day: number,
): Date {
  const wallMs = Date.UTC(year, month - 1, day)
  const offsetAt = (ms: number) => tzOffsetMinFor(timeZone, new Date(ms))
  const before = offsetAt(wallMs - DAY_MS)
  const after = offsetAt(wallMs + DAY_MS)
  const valid = [before, after]
    .map((offset) => ({ offset, ms: wallMs + offset * 60000 }))
    .filter(({ offset, ms }) => offsetAt(ms) === offset)
    .map(({ ms }) => ms)
  // Neither fits when the clocks skip midnight: the day starts at the jump.
  return new Date(
    valid.length > 0 ? Math.min(...valid) : wallMs + before * 60000,
  )
}

// Tool input wins, then MCP_DEFAULT_TIME_ZONE, then UTC.
export function resolveTimeZone(
  input: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string {
  for (const candidate of [input, env.MCP_DEFAULT_TIME_ZONE]) {
    if (candidate && isValidTimeZone(candidate)) return candidate
  }
  return 'UTC'
}
