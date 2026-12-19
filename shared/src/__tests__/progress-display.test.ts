import { describe, expect, it } from 'vitest'

import {
  computeWinEta,
  describeRecapDay,
  formatWinEta,
  isDayWon,
  progressCells,
  splitBarUnits,
  streakMilestone,
  timedMinutes,
} from '../progress-display'

const at = (h: number, m: number) => new Date(2026, 4, 1, h, m)
const WORKDAY = { workdayStartMin: 8 * 60 + 30, workdayEndMin: 24 * 60 }

describe('splitBarUnits', () => {
  it('reads empty on a no-tasks day (todo 0)', () => {
    expect(splitBarUnits({ done: 30, lives: 10, todo: 0, count: 24 })).toEqual({
      doneUnits: 0,
      livesUnits: 0,
      timerUnits: 0,
    })
  })

  it('splits done and lives fill proportionally', () => {
    // done 6/24h of bar, lives another 6/24
    const s = splitBarUnits({ done: 60, lives: 60, todo: 240, count: 24 })
    expect(s).toEqual({ doneUnits: 6, livesUnits: 6, timerUnits: 0 })
  })

  it('never reads full before the day is won, despite rounding', () => {
    // 99% of the way there rounds to the full cell count — clamp to count-1.
    const s = splitBarUnits({ done: 237, lives: 0, todo: 240, count: 24 })
    expect(s.doneUnits + s.livesUnits).toBe(23)
  })

  it('reads exactly full the moment done + lives reaches the target', () => {
    const s = splitBarUnits({ done: 180, lives: 60, todo: 240, count: 24 })
    expect(s.doneUnits + s.livesUnits).toBe(24)
    expect(s.livesUnits).toBeGreaterThan(0) // lives visibly carried the win
  })

  it('shows all-done fill with no lives band when done alone wins', () => {
    const s = splitBarUnits({ done: 300, lives: 120, todo: 240, count: 24 })
    expect(s).toEqual({ doneUnits: 24, livesUnits: 0, timerUnits: 0 })
  })
})

describe('splitBarUnits timer segment', () => {
  it('trails done and lives with the timed share', () => {
    const s = splitBarUnits({ done: 60, lives: 30, todo: 240, count: 24, timer: 60 })
    expect(s).toEqual({ doneUnits: 6, livesUnits: 3, timerUnits: 6 })
  })

  it('never fills the last unit, however much time is on timers', () => {
    const s = splitBarUnits({ done: 60, lives: 0, todo: 240, count: 24, timer: 900 })
    expect(s.doneUnits + s.livesUnits + s.timerUnits).toBe(23)
  })

  it('keeps the strip fraction so a running timer moves smoothly', () => {
    const s = splitBarUnits({ done: 0, lives: 0, todo: 600, count: 100, timer: 1 })
    expect(s.timerUnits).toBeCloseTo(100 / 600)
  })

  it('adds nothing once the day is won', () => {
    const s = splitBarUnits({ done: 200, lives: 40, todo: 240, count: 24, timer: 60 })
    expect(s.timerUnits).toBe(0)
  })
})

describe('timedMinutes', () => {
  const now = new Date('2026-05-01T12:00:00Z')

  it('sums paused timers and extrapolates running ones to now, uncapped', () => {
    expect(
      timedMinutes(
        [
          { taskId: 'a', seconds: 600, startedAtMs: null },
          { taskId: 'b', seconds: 300, startedAtMs: now.getTime() - 15 * 60_000 },
        ],
        now,
      ),
    ).toBe(30)
  })

  it('treats a missing payload (stale cache) as zero', () => {
    expect(timedMinutes(undefined, now)).toBe(0)
  })

  it('ignores clock skew that puts a start in the future', () => {
    expect(
      timedMinutes([{ taskId: 'a', seconds: 60, startedAtMs: now.getTime() + 60_000 }], now),
    ).toBe(1)
  })
})

describe('progressCells', () => {
  it('marks timed cells after lives', () => {
    const cells = progressCells({
      count: 8,
      done: 30,
      lives: 15,
      todo: 120,
      shouldBeDone: 0,
      timer: 30,
    })
    expect(cells.map((c) => c.fill)).toEqual([
      'done',
      'done',
      'lives',
      'timer',
      'timer',
      'empty',
      'empty',
      'empty',
    ])
  })

  it('lays out done, lives, then empty cells with the tick marker', () => {
    const cells = progressCells({
      count: 8,
      done: 30,
      lives: 30,
      todo: 120,
      shouldBeDone: 60,
    })
    expect(cells.map((c) => c.fill)).toEqual([
      'done',
      'done',
      'lives',
      'lives',
      'empty',
      'empty',
      'empty',
      'empty',
    ])
    // tick at round(60/120*8) = cell 4 (index 3) — inside the lives band,
    // proving lives fill can sit past the tick while pace lags.
    expect(cells.findIndex((c) => c.isTick)).toBe(3)
  })

  it('renders no tick before the workday (shouldBeDone 0)', () => {
    const cells = progressCells({
      count: 8,
      done: 0,
      lives: 0,
      todo: 120,
      shouldBeDone: 0,
    })
    expect(cells.some((c) => c.isTick)).toBe(false)
  })
})

describe('isDayWon / streakMilestone', () => {
  it('wins when done + lives covers a positive target', () => {
    expect(isDayWon({ done: 100, lives: 40, todo: 120 })).toBe(true)
    expect(isDayWon({ done: 100, lives: 10, todo: 120 })).toBe(false)
  })

  it('never celebrates a no-tasks day', () => {
    expect(isDayWon({ done: 0, lives: 0, todo: 0 })).toBe(false)
  })

  it('recognizes exactly the milestone streaks', () => {
    expect(streakMilestone(7)).toBe(7)
    expect(streakMilestone(30)).toBe(30)
    expect(streakMilestone(8)).toBeNull()
    expect(streakMilestone(0)).toBeNull()
  })
})

describe('describeRecapDay', () => {
  const base = {
    date: '2026-5-2',
    done: 130,
    livesBefore: 30,
    livesAfter: 100,
    streakBefore: 4,
    streakAfter: 5,
  }

  it('describes a surplus win as banking', () => {
    expect(describeRecapDay({ ...base, won: true })).toEqual({
      headline: 'Won',
      detail: '2h10 done · +1h10 banked · streak 5',
    })
  })

  it('describes a lives-carried win as spending', () => {
    expect(
      describeRecapDay({ ...base, won: true, livesBefore: 120, livesAfter: 70 }),
    ).toEqual({
      headline: 'Won',
      detail: '2h10 done · won on 0h50 of Lives · streak 5',
    })
  })

  it('states a loss honestly — wipe and reset, no softening', () => {
    expect(
      describeRecapDay({
        ...base,
        won: false,
        done: 40,
        livesBefore: 180,
        livesAfter: 0,
        streakBefore: 9,
        streakAfter: 0,
      }),
    ).toEqual({
      headline: 'Lost',
      detail: '0h40 done · bank 3h wiped · streak 9 → 0',
    })
  })

  it('omits the wipe clause when nothing was banked', () => {
    expect(
      describeRecapDay({
        ...base,
        won: false,
        livesBefore: 0,
        livesAfter: 0,
        streakBefore: 3,
        streakAfter: 0,
      }),
    ).toEqual({
      headline: 'Lost',
      detail: '2h10 done · streak 3 → 0',
    })
  })
})

describe('computeWinEta', () => {
  it('reports won once done + lives covers the target', () => {
    expect(
      computeWinEta({ now: at(10, 0), done: 100, lives: 40, todo: 120, ...WORKDAY }),
    ).toEqual({ kind: 'won' })
  })

  it('projects from the completion-credited pace so far', () => {
    // 60 done in the 90 min since 8:30 → pace 2/3 min per min;
    // 60 remaining → 90 more minutes → 11:30.
    const eta = computeWinEta({
      now: at(10, 0),
      done: 60,
      lives: 0,
      todo: 120,
      ...WORKDAY,
    })
    expect(eta).toEqual({ kind: 'eta', minutesOfDay: 11 * 60 + 30 })
  })

  it('falls back to the tick pace before any completion', () => {
    // Nothing done at 8:30: full 930-min window for the full target → 24:00.
    const eta = computeWinEta({
      now: at(8, 30),
      done: 0,
      lives: 0,
      todo: 930,
      ...WORKDAY,
    })
    expect(eta).toEqual({ kind: 'eta', minutesOfDay: 24 * 60 })
  })

  it('formats past-midnight projections as >24:00', () => {
    const eta = computeWinEta({
      now: at(23, 0),
      done: 10,
      lives: 0,
      todo: 600,
      ...WORKDAY,
    })
    expect(formatWinEta(eta)).toBe('>24:00')
    expect(formatWinEta({ kind: 'won' })).toBe('won')
    expect(formatWinEta({ kind: 'eta', minutesOfDay: 11 * 60 + 5 })).toBe(
      '11:05',
    )
  })
})
