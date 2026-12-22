// Storage behind the token cache, typed structurally so the shared package
// doesn't depend on expo-secure-store (and tests can pass a fake). Every
// method may throw — on iOS, a keychain read throws while the item is
// locked away (errSecInteractionNotAllowed).
export type SecretStore = {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

export type TokenCache = {
  getToken(key: string): Promise<string | null>
  saveToken(key: string, value: string): Promise<void>
  clearToken(key: string): Promise<void>
}

// Persistent per-key marker: that key was rewritten under the store's current
// accessibility. Bump the version if the accessibility changes again.
export const KEYCHAIN_MIGRATION_FLAG = '__dtn_keychain_after_first_unlock_v1'
export const migrationFlagKey = (key: string) =>
  `${KEYCHAIN_MIGRATION_FLAG}:${key}`
// Copy of a key's value kept while its rewrite is in progress, so a process
// killed between remove and add can't lose it.
export const rewriteBackupKey = (key: string) => `${key}__dtn_rewrite_backup`

// Clerk keeps its client JWT — the long-lived proof of the session — in this
// cache and reads it before EVERY Frontend API request. Answering `null` when
// the read merely FAILED tells Clerk there is no client: the request goes out
// with no credentials, Clerk answers with a brand-new empty client, and the
// app is signed out (ADR-0007's "no session at all" trigger) while the real
// session is still alive in the keychain.
//
// So a failed read falls back to the last value this process saw, and only a
// store that genuinely holds nothing answers `null`. Writes update that
// in-memory copy first, so it is always the newest token.
//
// Items written before the store's accessibility changed keep their old
// accessibility (an iOS keychain update only replaces the data), so the first
// successful read of each key rewrites it once under the store's current
// setting: back up to a fresh key, remove, add, drop the backup. If the
// process dies mid-way, the next read restores from the backup.
export function createResilientTokenCache(store: SecretStore): TokenCache {
  const memory = new Map<string, string>()
  // Keys whose stored copy the rewrite removed but couldn't put back: the
  // store's "nothing here" is our doing, not a sign-out.
  const lostInRewrite = new Set<string>()
  const migrated = new Set<string>()

  const isMigrated = async (key: string): Promise<boolean> => {
    if (migrated.has(key)) return true
    try {
      if ((await store.get(migrationFlagKey(key))) === null) return false
    } catch {
      return true // can't tell right now — skip, try again next launch
    }
    migrated.add(key)
    return true
  }

  const migrate = async (key: string, value: string) => {
    if (await isMigrated(key)) return
    const backup = rewriteBackupKey(key)
    try {
      await store.set(backup, value)
      await store.remove(key)
      lostInRewrite.add(key)
      await store.set(key, value)
      lostInRewrite.delete(key)
      await store.set(migrationFlagKey(key), '1')
      migrated.add(key)
      await store.remove(backup)
    } catch {
      // The in-memory copy (and the backup, if written) still holds the
      // token, and Clerk saves it again on its next response; the rewrite is
      // retried on the next launch.
    }
  }

  // A previous process died mid-rewrite: put the backup back under its key.
  const restoreFromBackup = async (key: string): Promise<string | null> => {
    const backup = rewriteBackupKey(key)
    let value: string | null
    try {
      value = await store.get(backup)
    } catch {
      return null
    }
    if (value === null) return null
    try {
      await store.set(key, value)
      await store.set(migrationFlagKey(key), '1')
      migrated.add(key)
      await store.remove(backup)
    } catch {
      lostInRewrite.add(key) // keep serving it from memory meanwhile
    }
    return value
  }

  return {
    async getToken(key) {
      let value: string | null
      try {
        value = await store.get(key)
      } catch {
        return memory.get(key) ?? null
      }
      if (value === null) {
        if (lostInRewrite.has(key) && memory.has(key)) {
          return memory.get(key) ?? null
        }
        const restored = await restoreFromBackup(key)
        if (restored !== null) {
          memory.set(key, restored)
          return restored
        }
        memory.delete(key)
        return null
      }
      memory.set(key, value)
      await migrate(key, value)
      return value
    },
    async saveToken(key, value) {
      memory.set(key, value)
      try {
        await store.set(key, value)
        lostInRewrite.delete(key)
      } catch {
        // Kept in memory; the next save (every Clerk response) tries again.
      }
    },
    async clearToken(key) {
      memory.delete(key)
      lostInRewrite.delete(key)
      try {
        await store.remove(key)
        await store.remove(rewriteBackupKey(key))
      } catch {
        // ignore
      }
    },
  }
}
