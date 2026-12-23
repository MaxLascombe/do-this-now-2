import { describe, expect, it } from 'vitest'

import {
  dateString,
  getUserToday,
  newSafeDate,
  nextOccurrence,
  projectNextOccurrence,
} from '../helpers'
import {
  findExceptionRange,
  formatExceptionRange,
  formatRepeatExceptions,
  mergeRepeatExceptions,
  nextExceptionRow,
  sanitizeRepeatExceptions,
  setExceptionRowEnd,
  setExceptionRowStart,
  withRepeatExceptionsLabel,
} from '../repeat-exceptions'
import {
  mergeTaskEdits,
  normalizeRepeatExceptions,
  taskInputSchema,
  taskToInput,
  withNewTaskDefaults,
} from '../task-input'
import {
  applyFullCompletion,
  completeTaskTransition,
} from '../task-transitions'
import { makeTask } from './_factories'

// 2027-07-16 is a Friday; 2027-06-28 a Monday.
const VACATION = [{ start: '2027-7-1', end: '2027-7-14' }]
const key = (d: Date | undefined) => (d ? dateString(d) : undefined)
const day = (k: string) => newSafeDate(k)

describe('findExceptionRange', () => {
  it('is inclusive on both ends, by calendar day', () => {
    expect(findExceptionRange(day('2027-6-30'), VACATION)).toBeUndefined()
    expect(findExceptionRange(day('2027-7-1'), VACATION)).toBe(VACATION[0])
    expect(findExceptionRange(day('2027-7-14'), VACATION)).toBe(VACATION[0])
    // Time of day never matters: late evening of the last day is inside.
    expect(
      findExceptionRange(new Date(2027, 6, 14, 23, 59), VACATION),
    ).toBe(VACATION[0])
    expect(findExceptionRange(day('2027-7-15'), VACATION)).toBeUndefined()
  })

  it('accepts zero-padded keys', () => {
    expect(
      findExceptionRange(day('2027-7-3'), [
        { start: '2027-07-01', end: '2027-07-04' },
      ]),
    ).toBeDefined()
  })
})

describe('nextOccurrence skips exception ranges — anchored', () => {
  it('daily: resumes the day after the range', () => {
    const t = makeTask({ repeat: 'Daily', due: '2027-6-30', repeatExceptions: VACATION })
    expect(key(nextOccurrence(t, day('2027-6-30')))).toBe('2027-7-15')
  })

  it('weekly: drops every occurrence inside, keeps the weekday after', () => {
    // Mon 6-28 → 7-5 and 7-12 are inside → Mon 7-19.
    const t = makeTask({ repeat: 'Weekly', due: '2027-6-28', repeatExceptions: VACATION })
    expect(key(nextOccurrence(t, day('2027-6-28')))).toBe('2027-7-19')
  })

  it('monthly: skips the month whose date is covered', () => {
    const t = makeTask({
      repeat: 'Monthly',
      due: '2027-6-5',
      repeatExceptions: [{ start: '2027-7-1', end: '2027-7-31' }],
    })
    expect(key(nextOccurrence(t, day('2027-6-5')))).toBe('2027-8-5')
  })

  it('weekdays: the schedule continues as normal after the range', () => {
    // Range ends Fri 7-16 → next weekday occurrence is Mon 7-19.
    const t = makeTask({
      repeat: 'Weekdays',
      due: '2027-6-30',
      repeatExceptions: [{ start: '2027-7-1', end: '2027-7-16' }],
    })
    expect(key(nextOccurrence(t, day('2027-6-30')))).toBe('2027-7-19')
  })

  it('back-to-back ranges are skipped as one', () => {
    const t = makeTask({
      repeat: 'Daily',
      due: '2027-6-30',
      repeatExceptions: [
        { start: '2027-7-1', end: '2027-7-5' },
        { start: '2027-7-6', end: '2027-7-10' },
      ],
    })
    expect(key(nextOccurrence(t, day('2027-6-30')))).toBe('2027-7-11')
  })

  it('a single-day range skips just that day', () => {
    const t = makeTask({
      repeat: 'Daily',
      due: '2027-7-3',
      repeatExceptions: [{ start: '2027-7-4', end: '2027-7-4' }],
    })
    expect(key(nextOccurrence(t, day('2027-7-3')))).toBe('2027-7-5')
  })

  it('a range that misses the next occurrence changes nothing', () => {
    const t = makeTask({
      repeat: 'Weekly',
      due: '2027-6-28',
      repeatExceptions: [{ start: '2027-7-6', end: '2027-7-10' }],
    })
    expect(key(nextOccurrence(t, day('2027-6-28')))).toBe('2027-7-5')
  })

  it('no ranges / legacy rows without the field behave as before', () => {
    const t = makeTask({ repeat: 'Daily', due: '2027-6-30' })
    expect(key(nextOccurrence({ ...t, repeatExceptions: undefined }, day('2027-6-30')))).toBe(
      '2027-7-1',
    )
  })
})

describe('nextOccurrence skips exception ranges — rolling', () => {
  const rolling = (over: Parameters<typeof makeTask>[0]) =>
    makeTask({ timeframeType: 'fluid', timeFrame: 10, rolling: true, ...over })

  it('weekly: a next due inside the range moves to the day after it', () => {
    // Done Mon 6-28 → 7-5 is inside → Thu 7-15 (day after the range).
    const t = rolling({ repeat: 'Weekly', due: '2027-6-28', repeatExceptions: VACATION })
    expect(key(nextOccurrence(t, day('2027-6-28')))).toBe('2027-7-15')
  })

  it('weekdays: the day after a range ending Friday is a Saturday → Monday', () => {
    const t = rolling({
      repeat: 'Weekdays',
      due: '2027-6-30',
      repeatExceptions: [{ start: '2027-7-1', end: '2027-7-16' }],
    })
    expect(key(nextOccurrence(t, day('2027-6-30')))).toBe('2027-7-19')
  })

  it('custom Mon/Wed/Fri resumes on the first picked weekday after the range', () => {
    const t = rolling({
      repeat: 'Custom',
      repeatUnit: 'week',
      repeatWeekdays: [false, true, false, true, false, true, false],
      due: '2027-6-30',
      repeatExceptions: VACATION, // ends Wed 7-14 → Thu 7-15 isn't picked
    })
    expect(key(nextOccurrence(t, day('2027-6-30')))).toBe('2027-7-16')
  })

  it('back-to-back ranges push past both', () => {
    const t = rolling({
      repeat: 'Daily',
      due: '2027-6-30',
      repeatExceptions: [
        { start: '2027-7-1', end: '2027-7-5' },
        { start: '2027-7-6', end: '2027-7-6' },
      ],
    })
    expect(key(nextOccurrence(t, day('2027-6-30')))).toBe('2027-7-7')
  })

  it("uses the user's calendar day, not the server's", () => {
    // 2027-07-01 01:30 UTC: still Jun 30 in New York (+240), already Jul 1
    // in Berlin (-120). Range is Jul 2–14.
    const now = new Date('2027-07-01T01:30:00Z')
    const t = rolling({
      repeat: 'Daily',
      due: '2027-6-30',
      repeatExceptions: [{ start: '2027-7-2', end: '2027-7-14' }],
    })
    const ny = getUserToday(240, now).todayDate
    const berlin = getUserToday(-120, now).todayDate
    expect(key(nextOccurrence(t, ny))).toBe('2027-7-1')
    expect(key(nextOccurrence(t, berlin))).toBe('2027-7-15')
  })
})

describe('completion paths skip exception ranges', () => {
  const now = new Date(2027, 5, 30, 18, 0)
  const today = day('2027-6-30')

  it('completeTaskTransition reschedules past the range', () => {
    const t = makeTask({ repeat: 'Daily', due: '2027-6-30', repeatExceptions: VACATION })
    const r = completeTaskTransition(t, now, today)
    expect(r.kind).toBe('finish-and-reschedule')
    if (r.kind === 'finish-and-reschedule') expect(r.nextTask.due).toBe('2027-7-15')
  })

  it('fluid full completion reschedules past the range', () => {
    const t = makeTask({
      repeat: 'Weekly',
      due: '2027-6-28',
      timeframeType: 'fluid',
      timeFrame: 20,
      repeatExceptions: VACATION,
    })
    const r = applyFullCompletion({ task: t, actualSeconds: 1200, now, today })
    expect(r.nextTask?.due).toBe('2027-7-19')
  })

  it('a Child (zero time frame) reschedules past the range', () => {
    const t = makeTask({
      repeat: 'Daily',
      due: '2027-6-30',
      timeFrame: 0,
      timekeeperId: 'keeper',
      repeatExceptions: VACATION,
    })
    const r = applyFullCompletion({ task: t, actualSeconds: 0, now, today })
    expect(r.nextTask?.due).toBe('2027-7-15')
  })

  it('fixed catch-up: each of the N advances lands outside the range', () => {
    // 3 × 10 min done on 6-29 → advances 6-30, then skips 7-1..7-14 → 7-15, 7-16.
    const t = makeTask({
      repeat: 'Daily',
      due: '2027-6-29',
      timeframeType: 'fixed',
      timeFrame: 10,
      repeatExceptions: VACATION,
    })
    const r = applyFullCompletion({
      task: t,
      actualSeconds: 3 * 600,
      now,
      today: day('2027-6-29'),
    })
    expect(r.completions).toBe(3)
    expect(r.nextTask?.due).toBe('2027-7-16')
  })
})

describe('Daily Target projection skips exception ranges', () => {
  it('projectNextOccurrence walks over the range', () => {
    const t = makeTask({ repeat: 'Daily', due: '2027-6-30', repeatExceptions: VACATION })
    const today = day('2027-6-30')
    const seen: string[] = []
    let d: Date | undefined = day(t.due)
    while (d && d <= day('2027-7-17')) {
      seen.push(dateString(d))
      d = projectNextOccurrence(t, d, today)
    }
    expect(seen).toEqual(['2027-6-30', '2027-7-15', '2027-7-16', '2027-7-17'])
  })
})

describe('normalizeRepeatExceptions (save path)', () => {
  const base = taskToInput(
    makeTask({ repeat: 'Daily', due: '2027-7-3', timeFrame: 10, timeframeType: 'fluid' }),
  )

  it('moves a current due date inside a new range past it (anchored)', () => {
    const out = normalizeRepeatExceptions({ ...base, repeatExceptions: VACATION })
    expect(out.due).toBe('2027-7-15')
  })

  it('anchored weekly lands on the first occurrence after the range', () => {
    const out = normalizeRepeatExceptions({
      ...base,
      repeat: 'Weekly',
      due: '2027-7-5',
      repeatExceptions: VACATION,
    })
    expect(out.due).toBe('2027-7-19')
  })

  it('rolling moves to the day after the range', () => {
    const out = normalizeRepeatExceptions({
      ...base,
      repeat: 'Weekly',
      due: '2027-7-5',
      rolling: true,
      repeatExceptions: VACATION,
    })
    expect(out.due).toBe('2027-7-15')
  })

  it('leaves a due date outside every range alone', () => {
    const out = normalizeRepeatExceptions({
      ...base,
      due: '2027-6-30',
      repeatExceptions: VACATION,
    })
    expect(out.due).toBe('2027-6-30')
  })

  it('clears ranges on a one-off task and never moves its due date', () => {
    const out = normalizeRepeatExceptions({
      ...base,
      repeat: 'No Repeat',
      repeatExceptions: VACATION,
    })
    expect(out.repeatExceptions).toEqual([])
    expect(out.due).toBe('2027-7-3')
  })

  it('tidies the list: reversed ranges swap, duplicates drop, sorted', () => {
    const out = normalizeRepeatExceptions({
      ...base,
      due: '2027-1-1',
      repeatExceptions: [
        { start: '2027-8-10', end: '2027-8-1' },
        { start: '2027-07-01', end: '2027-07-14' },
        { start: '2027-7-1', end: '2027-7-14' },
      ],
    })
    expect(out.repeatExceptions).toEqual([
      { start: '2027-7-1', end: '2027-7-14' },
      { start: '2027-8-1', end: '2027-8-10' },
    ])
  })
})

describe('schema and defaults', () => {
  it('new tasks start with no ranges', () => {
    const body = withNewTaskDefaults({
      title: 't',
      emoji: '🏃',
      due: '2027-6-1',
      dueTime: null,
      repeat: 'Daily',
      repeatInterval: 1,
      repeatUnit: 'day',
      repeatWeekdays: [false, false, false, false, false, false, false],
      subtasks: [],
    })
    const parsed = taskInputSchema.parse(body)
    expect(parsed.repeatExceptions).toEqual([])
  })

  it('rejects impossible dates', () => {
    const input = { ...taskToInput(makeTask({ timeFrame: 5 })) }
    expect(
      taskInputSchema.safeParse({
        ...input,
        repeatExceptions: [{ start: '2027-2-30', end: '2027-3-1' }],
      }).success,
    ).toBe(false)
  })

  it('an update without the field leaves it absent (server keeps stored)', () => {
    const { repeatExceptions: _drop, ...input } = taskToInput(
      makeTask({ timeFrame: 5 }),
    )
    expect(taskInputSchema.parse(input).repeatExceptions).toBeUndefined()
  })
})

describe('mergeTaskEdits merges ranges as a set', () => {
  const A = { start: '2027-7-1', end: '2027-7-14' }
  const B = { start: '2027-8-1', end: '2027-8-3' }
  const C = { start: '2027-9-9', end: '2027-9-9' }
  const input = (ranges: typeof VACATION) =>
    ({
      ...taskToInput(makeTask({ repeat: 'Daily', timeFrame: 5 })),
      repeatExceptions: ranges,
    })

  it('keeps both sides additions and honors removals', () => {
    // base {A,B}; user removed B and added C; server added... nothing new but
    // kept A and B → result {A, C}.
    expect(
      mergeTaskEdits(input([A, B]), input([A, C]), input([A, B])).repeatExceptions,
    ).toEqual([A, C])
    // base {A}; user added B; server (MCP) added C → {A, B, C}.
    expect(
      mergeTaskEdits(input([A]), input([A, B]), input([A, C])).repeatExceptions,
    ).toEqual([A, B, C])
    // base {A, B}; user added C; server removed A → {B, C}.
    expect(
      mergeTaskEdits(input([A, B]), input([A, B, C]), input([B])).repeatExceptions,
    ).toEqual([B, C])
  })

  it("takes the server's list when the user didn't touch it", () => {
    expect(
      mergeTaskEdits(input([A]), input([A]), input([A, B])).repeatExceptions,
    ).toEqual([A, B])
  })

  it('mergeRepeatExceptions alone', () => {
    expect(mergeRepeatExceptions([], [A], [B])).toEqual([A, B])
  })
})

describe('labels', () => {
  const today = day('2027-6-1')

  it('formats ranges compactly', () => {
    expect(formatExceptionRange({ start: '2027-7-1', end: '2027-7-14' }, today)).toBe(
      'Jul 1–14',
    )
    expect(formatExceptionRange({ start: '2027-7-28', end: '2027-8-3' }, today)).toBe(
      'Jul 28–Aug 3',
    )
    expect(formatExceptionRange({ start: '2027-7-4', end: '2027-7-4' }, today)).toBe(
      'Jul 4',
    )
    expect(
      formatExceptionRange({ start: '2027-12-28', end: '2028-1-3' }, today),
    ).toBe('Dec 28, 2027–Jan 3, 2028')
    expect(
      formatExceptionRange({ start: '2028-3-1', end: '2028-3-2' }, today),
    ).toBe('Mar 1–2, 2028')
  })

  it('summarizes only ranges not yet over', () => {
    const ranges = [
      { start: '2027-5-1', end: '2027-5-3' }, // past
      { start: '2027-7-1', end: '2027-7-14' },
    ]
    expect(formatRepeatExceptions(ranges, today)).toBe('skips Jul 1–14')
    expect(formatRepeatExceptions([ranges[0]], today)).toBeNull()
    expect(withRepeatExceptionsLabel('weekly', ranges, today)).toBe(
      'weekly · skips Jul 1–14',
    )
    expect(withRepeatExceptionsLabel(null, ranges, today)).toBeNull()
  })

  it('caps the summary at two ranges', () => {
    const ranges = [
      { start: '2027-7-1', end: '2027-7-2' },
      { start: '2027-8-1', end: '2027-8-1' },
      { start: '2027-9-1', end: '2027-9-1' },
    ]
    expect(formatRepeatExceptions(ranges, today)).toBe('skips Jul 1–2, Aug 1 +1')
  })

  it('sanitize handles null', () => {
    expect(sanitizeRepeatExceptions(null)).toEqual([])
  })
})

describe('"Except" ranges together with Repeat until', () => {
  const now = new Date(2027, 5, 30, 18, 0)
  const today = day('2027-6-30')

  it('a range inside the series skips; the series still ends at until', () => {
    const t = makeTask({
      repeat: 'Daily',
      due: '2027-6-30',
      repeatUntil: '2027-7-20',
      repeatExceptions: VACATION,
    })
    expect(key(nextOccurrence(t, today))).toBe('2027-7-15')
    // Walk the projection: 6-30, skip 7-1..7-14, 7-15..7-20, then nothing.
    const seen: string[] = []
    let d: Date | undefined = day(t.due)
    while (d) {
      seen.push(dateString(d))
      d = projectNextOccurrence(t, d, today)
    }
    expect(seen).toEqual([
      '2027-6-30',
      '2027-7-15',
      '2027-7-16',
      '2027-7-17',
      '2027-7-18',
      '2027-7-19',
      '2027-7-20',
    ])
  })

  it('a range that covers the until date ends the series', () => {
    const t = makeTask({
      repeat: 'Daily',
      due: '2027-6-30',
      repeatUntil: '2027-7-10',
      repeatExceptions: VACATION,
    })
    expect(nextOccurrence(t, today)).toBeUndefined()
    expect(completeTaskTransition(t, now, today).kind).toBe('finish-and-delete')
  })

  it('rolling: the day after the range past until ends the series', () => {
    const t = makeTask({
      repeat: 'Weekly',
      due: '2027-6-28',
      timeframeType: 'fluid',
      timeFrame: 10,
      rolling: true,
      repeatUntil: '2027-7-14',
      repeatExceptions: VACATION,
    })
    expect(nextOccurrence(t, day('2027-6-28'))).toBeUndefined()
    expect(
      key(nextOccurrence({ ...t, repeatUntil: '2027-7-15' }, day('2027-6-28'))),
    ).toBe('2027-7-15')
  })

  it('fixed catch-up skips the range and stops at until', () => {
    const t = makeTask({
      repeat: 'Daily',
      due: '2027-6-29',
      timeframeType: 'fixed',
      timeFrame: 10,
      repeatExceptions: VACATION,
    })
    const run = (repeatUntil: string) =>
      applyFullCompletion({
        task: { ...t, repeatUntil },
        actualSeconds: 3 * 600,
        now,
        today: day('2027-6-29'),
      })
    // 6-29 done → 6-30, (skip) 7-15, 7-16.
    expect(run('2027-7-16').nextTask?.due).toBe('2027-7-16')
    // Until 7-15: 6-30, 7-15, then the series is over → row removed.
    const ended = run('2027-7-15')
    expect(ended.nextTask).toBeNull()
    expect(ended.completions).toBe(3)
  })

  it('save path: moves past the range only if that stays within until', () => {
    const base = {
      ...taskToInput(
        makeTask({ repeat: 'Daily', due: '2027-7-3', timeFrame: 10, timeframeType: 'fluid' }),
      ),
      repeatExceptions: VACATION,
    }
    expect(normalizeRepeatExceptions({ ...base, repeatUntil: '2027-7-20' }).due).toBe(
      '2027-7-15',
    )
    // The first occurrence after the range would be past until: the current
    // one is the series' last, and a save can't end the series.
    expect(normalizeRepeatExceptions({ ...base, repeatUntil: '2027-7-10' }).due).toBe(
      '2027-7-3',
    )
  })

  it('labels show both', () => {
    expect(
      withRepeatExceptionsLabel('daily until Jul 20', VACATION, day('2027-6-1')),
    ).toBe('daily until Jul 20 · skips Jul 1–14')
  })
})

describe('"Except" row editing', () => {
  it('a first row is today–today', () => {
    expect(nextExceptionRow([], new Date(2026, 11, 23))).toEqual({
      start: '2026-12-23',
      end: '2026-12-23',
    })
  })
  it('a further row starts the day after the previous row ends', () => {
    expect(
      nextExceptionRow([
        { start: '2026-1-1', end: '2026-1-2' },
        { start: '2026-12-20', end: '2026-12-31' },
      ]),
    ).toEqual({ start: '2027-1-1', end: '2027-1-1' })
  })
  it('a start past the end drags the end along', () => {
    expect(
      setExceptionRowStart({ start: '2026-7-1', end: '2026-7-3' }, '2026-7-9'),
    ).toEqual({ start: '2026-7-9', end: '2026-7-9' })
    expect(
      setExceptionRowStart({ start: '2026-7-1', end: '2026-7-14' }, '2026-7-2'),
    ).toEqual({ start: '2026-7-2', end: '2026-7-14' })
  })
  it('an end before the start clamps to the start', () => {
    expect(
      setExceptionRowEnd({ start: '2026-7-5', end: '2026-7-9' }, '2026-7-1'),
    ).toEqual({ start: '2026-7-5', end: '2026-7-5' })
    expect(
      setExceptionRowEnd({ start: '2026-7-5', end: '2026-7-9' }, '2026-7-14'),
    ).toEqual({ start: '2026-7-5', end: '2026-7-14' })
  })
})
