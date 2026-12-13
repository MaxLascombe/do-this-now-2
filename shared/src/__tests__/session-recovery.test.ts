import { describe, expect, it, vi } from 'vitest'

import {
  isSessionExistsError,
  type RecoverableClerk,
  recoverSession,
} from '../session-recovery'

type Client = NonNullable<RecoverableClerk['client']>

function fakeClerk(
  client: Partial<Client> | null,
  opts: { afterReload?: Partial<Client> } = {},
) {
  const setActive = vi.fn<RecoverableClerk['setActive']>(async () => {})
  const clerk: RecoverableClerk = { setActive, client: null }
  if (client) {
    const full: Client = {
      lastActiveSessionId: null,
      activeSessions: [],
      sessions: [],
      reload: vi.fn(async () => {
        // Clerk mutates the client in place on reload.
        if (opts.afterReload) Object.assign(full, opts.afterReload)
      }),
      ...client,
    }
    clerk.client = full
  }
  return { clerk, setActive }
}

describe('isSessionExistsError', () => {
  it('matches a Clerk error carrying the session_exists code', () => {
    expect(
      isSessionExistsError({
        errors: [{ code: 'session_exists', message: "You're already signed in." }],
      }),
    ).toBe(true)
  })

  it('matches when session_exists is not the first error', () => {
    expect(
      isSessionExistsError({
        errors: [{ code: 'form_param_nil' }, { code: 'session_exists' }],
      }),
    ).toBe(true)
  })

  it('ignores other Clerk error codes', () => {
    expect(
      isSessionExistsError({ errors: [{ code: 'form_password_incorrect' }] }),
    ).toBe(false)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'session_exists'],
    ['a plain Error', new Error('session_exists')],
    ['an object without errors', { code: 'session_exists' }],
    ['an empty errors array', { errors: [] }],
    ['errors that is not an array', { errors: 'session_exists' }],
  ])('returns false for %s', (_label, value) => {
    expect(isSessionExistsError(value)).toBe(false)
  })
})

describe('recoverSession', () => {
  it('reloads the client before choosing a session', async () => {
    // Stale local client says no sessions; the server knows better.
    const { clerk, setActive } = fakeClerk(
      {},
      { afterReload: { activeSessions: [{ id: 'sess_fresh' }] } },
    )
    await expect(recoverSession(clerk)).resolves.toBe(true)
    expect(clerk.client!.reload).toHaveBeenCalledOnce()
    expect(setActive).toHaveBeenCalledWith({ session: 'sess_fresh' })
  })

  it('prefers the last active session', async () => {
    const { clerk, setActive } = fakeClerk({
      lastActiveSessionId: 'sess_b',
      activeSessions: [{ id: 'sess_a' }, { id: 'sess_b' }],
    })
    await recoverSession(clerk)
    expect(setActive).toHaveBeenCalledWith({ session: 'sess_b' })
  })

  it('falls back to the first active session', async () => {
    const { clerk, setActive } = fakeClerk({
      lastActiveSessionId: 'sess_gone',
      activeSessions: [{ id: 'sess_a' }],
      sessions: [{ id: 'sess_z' }],
    })
    await recoverSession(clerk)
    expect(setActive).toHaveBeenCalledWith({ session: 'sess_a' })
  })

  it('falls back to any session when none is active', async () => {
    const { clerk, setActive } = fakeClerk({ sessions: [{ id: 'sess_z' }] })
    await expect(recoverSession(clerk)).resolves.toBe(true)
    expect(setActive).toHaveBeenCalledWith({ session: 'sess_z' })
  })

  it('still tries with the cached client when reload fails (offline)', async () => {
    const { clerk, setActive } = fakeClerk({
      activeSessions: [{ id: 'sess_a' }],
      reload: vi.fn(async () => {
        throw new Error('network down')
      }),
    })
    await expect(recoverSession(clerk)).resolves.toBe(true)
    expect(setActive).toHaveBeenCalledWith({ session: 'sess_a' })
  })

  it('returns false without calling setActive when there is no session', async () => {
    const { clerk, setActive } = fakeClerk({})
    await expect(recoverSession(clerk)).resolves.toBe(false)
    expect(setActive).not.toHaveBeenCalled()
  })

  it('returns false when Clerk has no client yet', async () => {
    const { clerk, setActive } = fakeClerk(null)
    await expect(recoverSession(clerk)).resolves.toBe(false)
    expect(setActive).not.toHaveBeenCalled()
  })

  it('propagates a setActive failure so callers can back off', async () => {
    const { clerk, setActive } = fakeClerk({ activeSessions: [{ id: 'sess_a' }] })
    setActive.mockRejectedValueOnce(new Error('setActive failed'))
    await expect(recoverSession(clerk)).rejects.toThrow('setActive failed')
  })
})
