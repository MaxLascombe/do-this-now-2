import { describe, expect, it } from 'vitest'

import {
  createResilientTokenCache,
  KEYCHAIN_MIGRATION_FLAG,
  type SecretStore,
} from '../token-cache'

const KEY = '__clerk_client_jwt'

// A keychain that can be "locked": every call throws while locked, as iOS
// does for a WHEN_UNLOCKED item (errSecInteractionNotAllowed).
function fakeStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const log: string[] = []
  const state = { locked: false }
  const guard = (op: string) => {
    log.push(op)
    if (state.locked) throw new Error('errSecInteractionNotAllowed')
  }
  const store: SecretStore = {
    get: async (k) => {
      guard(`get ${k}`)
      return data.get(k) ?? null
    },
    set: async (k, v) => {
      guard(`set ${k}`)
      data.set(k, v)
    },
    remove: async (k) => {
      guard(`remove ${k}`)
      data.delete(k)
    },
  }
  return { store, data, log, state }
}

describe('createResilientTokenCache', () => {
  it('returns the stored token', async () => {
    const { store } = fakeStore({ [KEY]: 'jwt-1', [KEYCHAIN_MIGRATION_FLAG]: '1' })
    const cache = createResilientTokenCache(store)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
  })

  it('answers null only when the store really holds nothing', async () => {
    const { store } = fakeStore()
    const cache = createResilientTokenCache(store)
    expect(await cache.getToken(KEY)).toBeNull()
  })

  // Regression: a locked-keychain read answered null, so Clerk sent its next
  // request with no client token, got a brand-new empty client back, and the
  // app showed the sign-in screen while the session was still alive.
  it('keeps answering the last token while the keychain is locked', async () => {
    const { store, state } = fakeStore({ [KEY]: 'jwt-1', [KEYCHAIN_MIGRATION_FLAG]: '1' })
    const cache = createResilientTokenCache(store)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
    state.locked = true
    expect(await cache.getToken(KEY)).toBe('jwt-1')
  })

  it('serves a token saved while locked, and persists it once unlocked', async () => {
    const { store, state, data } = fakeStore({ [KEY]: 'jwt-1', [KEYCHAIN_MIGRATION_FLAG]: '1' })
    const cache = createResilientTokenCache(store)
    await cache.getToken(KEY)
    state.locked = true
    await expect(cache.saveToken(KEY, 'jwt-2')).resolves.toBeUndefined()
    expect(await cache.getToken(KEY)).toBe('jwt-2')
    state.locked = false
    await cache.saveToken(KEY, 'jwt-3')
    expect(data.get(KEY)).toBe('jwt-3')
  })

  it('answers null on a locked read with nothing seen yet (cold start before first unlock)', async () => {
    const { store, state } = fakeStore({ [KEY]: 'jwt-1' })
    state.locked = true
    const cache = createResilientTokenCache(store)
    expect(await cache.getToken(KEY)).toBeNull()
  })

  it('rewrites a pre-existing item once, so it takes the new accessibility', async () => {
    const { store, log, data } = fakeStore({ [KEY]: 'jwt-1' })
    const cache = createResilientTokenCache(store)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
    expect(log).toEqual([
      `get ${KEY}`,
      `get ${KEYCHAIN_MIGRATION_FLAG}`,
      `remove ${KEY}`,
      `set ${KEY}`,
      `set ${KEYCHAIN_MIGRATION_FLAG}`,
    ])
    expect(data.get(KEY)).toBe('jwt-1')

    log.length = 0
    await cache.getToken(KEY)
    expect(log).toEqual([`get ${KEY}`])

    // A later launch sees the persisted flag and leaves the item alone.
    const relaunch = createResilientTokenCache(store)
    log.length = 0
    await relaunch.getToken(KEY)
    expect(log).toEqual([`get ${KEY}`, `get ${KEYCHAIN_MIGRATION_FLAG}`])
  })

  it('keeps the token in memory if the rewrite fails halfway', async () => {
    const { store, data } = fakeStore({ [KEY]: 'jwt-1' })
    const failingSet: SecretStore = {
      ...store,
      set: async () => {
        throw new Error('disk full')
      },
    }
    const cache = createResilientTokenCache(failingSet)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
    expect(data.has(KEY)).toBe(false)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
  })

  it('clearToken forgets the in-memory copy too', async () => {
    const { store, state } = fakeStore({ [KEY]: 'jwt-1', [KEYCHAIN_MIGRATION_FLAG]: '1' })
    const cache = createResilientTokenCache(store)
    await cache.getToken(KEY)
    await cache.clearToken(KEY)
    state.locked = true
    expect(await cache.getToken(KEY)).toBeNull()
  })
})
