import { describe, expect, it } from 'vitest'

import {
  BETWEEN_GUARD_SECONDS,
  EMPTY_BETWEEN,
  applyBetweenAction,
  betweenActive,
  betweenGuardAt,
  betweenGuardTripped,
  betweenSeconds,
} from '../between'

const t0 = new Date('2026-12-13T10:00:00Z')
const plus = (s: number) => new Date(t0.getTime() + s * 1000)

describe('betweenSeconds', () => {
  it('is the bank while paused', () => {
    expect(betweenSeconds({ startedAt: null, accumulatedSeconds: 42 }, plus(600))).toBe(42)
  })

  it('adds elapsed time while running', () => {
    expect(betweenSeconds({ startedAt: t0, accumulatedSeconds: 10 }, plus(90))).toBe(100)
  })

  it('accepts an ISO string startedAt (JSON hop / persisted cache)', () => {
    expect(
      betweenSeconds({ startedAt: t0.toISOString(), accumulatedSeconds: 0 }, plus(30)),
    ).toBe(30)
  })

  it('reads the server row shape too', () => {
    expect(
      betweenSeconds({ betweenStartedAt: t0, betweenAccumulatedSeconds: 5 }, plus(5)),
    ).toBe(10)
  })

  it('is 0 for a missing state', () => {
    expect(betweenSeconds(undefined, t0)).toBe(0)
  })
})

describe('applyBetweenAction', () => {
  it('start runs a paused clock, keeping its bank', () => {
    const s = applyBetweenAction({ startedAt: null, accumulatedSeconds: 60 }, { kind: 'start' }, t0)
    expect(s).toEqual({ startedAt: t0, accumulatedSeconds: 60 })
  })

  it('pause banks the running time', () => {
    const s = applyBetweenAction({ startedAt: t0, accumulatedSeconds: 60 }, { kind: 'pause' }, plus(30))
    expect(s).toEqual({ startedAt: null, accumulatedSeconds: 90 })
  })

  it('add rebases a running clock and floors at 0', () => {
    expect(
      applyBetweenAction({ startedAt: t0, accumulatedSeconds: 0 }, { kind: 'add', seconds: 60 }, plus(30)),
    ).toEqual({ startedAt: plus(30), accumulatedSeconds: 90 })
    expect(
      applyBetweenAction({ startedAt: null, accumulatedSeconds: 30 }, { kind: 'add', seconds: -300 }, t0),
    ).toEqual({ startedAt: null, accumulatedSeconds: 0 })
  })

  it('reset (Clear) discards everything', () => {
    expect(
      applyBetweenAction({ startedAt: t0, accumulatedSeconds: 500 }, { kind: 'reset' }, plus(10)),
    ).toEqual(EMPTY_BETWEEN)
  })
})

describe('betweenActive', () => {
  it('is false when empty, true when running or holding a paused bank', () => {
    expect(betweenActive(EMPTY_BETWEEN)).toBe(false)
    expect(betweenActive(undefined)).toBe(false)
    expect(betweenActive({ startedAt: t0, accumulatedSeconds: 0 })).toBe(true)
    expect(betweenActive({ startedAt: null, accumulatedSeconds: 3 })).toBe(true)
  })
})

describe('the 5-minute guard', () => {
  it('trips at the threshold', () => {
    const s = { startedAt: t0, accumulatedSeconds: 0 }
    expect(betweenGuardTripped(s, plus(BETWEEN_GUARD_SECONDS - 1))).toBe(false)
    expect(betweenGuardTripped(s, plus(BETWEEN_GUARD_SECONDS))).toBe(true)
  })

  it('schedules for when a running clock will cross it', () => {
    const s = { startedAt: t0, accumulatedSeconds: 60 }
    expect(betweenGuardAt(s, plus(60))).toEqual(plus(BETWEEN_GUARD_SECONDS - 60))
  })

  it('schedules nothing for a paused bank or one already past', () => {
    expect(betweenGuardAt({ startedAt: null, accumulatedSeconds: 10 }, t0)).toBeNull()
    expect(betweenGuardAt({ startedAt: t0, accumulatedSeconds: 0 }, plus(600))).toBeNull()
  })
})
