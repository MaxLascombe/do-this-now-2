import { describe, expect, it } from 'vitest'

import {
  createResilientTokenCache,
  migrationFlagKey,
  rewriteBackupKey,
  type SecretStore,
} from '../token-cache'

const KEY = '__clerk_client_jwt'
const FLAG = migrationFlagKey(KEY)
const BACKUP = rewriteBackupKey(KEY)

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
    const { store } = fakeStore({ [KEY]: 'jwt-1', [FLAG]: '1' })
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
    const { store, state } = fakeStore({ [KEY]: 'jwt-1', [FLAG]: '1' })
    const cache = createResilientTokenCache(store)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
    state.locked = true
    expect(await cache.getToken(KEY)).toBe('jwt-1')
  })

  it('serves a token saved while locked, and persists it once unlocked', async () => {
    const { store, state, data } = fakeStore({ [KEY]: 'jwt-1', [FLAG]: '1' })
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
      `get ${FLAG}`,
      `set ${BACKUP}`,
      `remove ${KEY}`,
      `set ${KEY}`,
      `set ${FLAG}`,
      `remove ${BACKUP}`,
    ])
    expect(data.get(KEY)).toBe('jwt-1')
    expect(data.has(BACKUP)).toBe(false)

    log.length = 0
    await cache.getToken(KEY)
    expect(log).toEqual([`get ${KEY}`])

    // A later launch sees the persisted flag and leaves the item alone.
    const relaunch = createResilientTokenCache(store)
    log.length = 0
    await relaunch.getToken(KEY)
    expect(log).toEqual([`get ${KEY}`, `get ${FLAG}`])
  })

  it('keeps the token in memory if the rewrite fails halfway', async () => {
    const { store, data } = fakeStore({ [KEY]: 'jwt-1' })
    const failingSet: SecretStore = {
      ...store,
      set: async (k, v) => {
        if (k === KEY) throw new Error('disk full')
        return store.set(k, v)
      },
    }
    const cache = createResilientTokenCache(failingSet)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
    expect(data.has(KEY)).toBe(false)
    expect(await cache.getToken(KEY)).toBe('jwt-1')
  })

  it('tracks the rewrite per key, so a second key is rewritten too', async () => {
    const OTHER = '__clerk_db_jwt'
    const { store, log } = fakeStore({ [KEY]: 'jwt-1', [OTHER]: 'db-1' })
    const cache = createResilientTokenCache(store)
    await cache.getToken(KEY)
    log.length = 0
    expect(await cache.getToken(OTHER)).toBe('db-1')
    expect(log).toContain(`remove ${OTHER}`)
    expect(log).toContain(`set ${OTHER}`)
  })

  // Review on #454: iOS can kill the app between remove and add, and the
  // in-memory copy dies with it. The backup written first survives.
  it('restores the token after a process killed mid-rewrite', async () => {
    const { store, data } = fakeStore({ [KEY]: 'jwt-1' })
    let sets = 0
    const dying: SecretStore = {
      ...store,
      set: async (k, v) => {
        // Let the backup through, then "die" on re-adding the key.
        if (++sets === 2) throw new Error('process killed')
        return store.set(k, v)
      },
    }
    await createResilientTokenCache(dying).getToken(KEY)
    expect(data.has(KEY)).toBe(false)
    expect(data.get(BACKUP)).toBe('jwt-1')

    const relaunch = createResilientTokenCache(store)
    expect(await relaunch.getToken(KEY)).toBe('jwt-1')
    expect(data.get(KEY)).toBe('jwt-1')
    expect(data.has(BACKUP)).toBe(false)
    expect(data.get(FLAG)).toBe('1')
  })

  it('clearToken forgets the in-memory copy too', async () => {
    const { store, state } = fakeStore({ [KEY]: 'jwt-1', [FLAG]: '1' })
    const cache = createResilientTokenCache(store)
    await cache.getToken(KEY)
    await cache.clearToken(KEY)
    expect(await cache.getToken(KEY)).toBeNull()
    state.locked = true
    expect(await cache.getToken(KEY)).toBeNull()
  })
})
