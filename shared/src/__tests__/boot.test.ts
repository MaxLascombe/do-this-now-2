import { afterEach, describe, expect, it, vi } from 'vitest'

import { bootFailure, CLERK_LOAD_TIMEOUT_MS, withTimeout } from '../boot'

describe('bootFailure', () => {
  it('reports a Clerk load error straight away', () => {
    expect(bootFailure({ status: 'error', elapsedMs: 0 })).toBe('clerk_failed')
  })

  it('never fails while offline, so cached data stays on screen', () => {
    expect(
      bootFailure({ status: 'error', elapsedMs: 0, online: false }),
    ).toBeNull()
    expect(
      bootFailure({
        status: 'loading',
        elapsedMs: 10 * CLERK_LOAD_TIMEOUT_MS,
        online: false,
      }),
    ).toBeNull()
  })

  it('is fine once Clerk is ready or degraded, however long it took', () => {
    const elapsedMs = 10 * CLERK_LOAD_TIMEOUT_MS
    expect(bootFailure({ status: 'ready', elapsedMs })).toBeNull()
    expect(bootFailure({ status: 'degraded', elapsedMs })).toBeNull()
  })

  it('waits while loading, then gives up at the timeout', () => {
    const t = CLERK_LOAD_TIMEOUT_MS
    expect(bootFailure({ status: 'loading', elapsedMs: t - 1 })).toBeNull()
    expect(bootFailure({ status: 'loading', elapsedMs: t })).toBe(
      'clerk_timeout',
    )
    expect(bootFailure({ status: undefined, elapsedMs: t })).toBe(
      'clerk_timeout',
    )
  })
})

describe('withTimeout', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolves with the value when the promise settles in time', async () => {
    await expect(
      withTimeout(Promise.resolve('tok'), 50, () => new Error('late')),
    ).resolves.toBe('tok')
  })

  it('passes through a rejection', async () => {
    await expect(
      withTimeout(
        Promise.reject(new Error('boom')),
        50,
        () => new Error('late'),
      ),
    ).rejects.toThrow('boom')
  })

  // Regression: Clerk's getToken() never settles when Clerk fails to load.
  it('rejects a promise that never settles', async () => {
    vi.useFakeTimers()
    const never = new Promise<string>(() => {})
    const result = withTimeout(
      never,
      15_000,
      () => new Error('auth_unavailable'),
    )
    const assertion = expect(result).rejects.toThrow('auth_unavailable')
    await vi.advanceTimersByTimeAsync(15_000)
    await assertion
  })
})
