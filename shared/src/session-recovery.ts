// The slice of Clerk's client object this needs, typed structurally so the
// shared package doesn't depend on Clerk (and tests can pass a fake).
type SessionLike = { id: string }
export type RecoverableClerk = {
  client?: {
    reload(): Promise<unknown>
    lastActiveSessionId: string | null
    activeSessions: SessionLike[]
    sessions: SessionLike[]
  } | null
  setActive(params: { session: string }): Promise<unknown>
}

// ADR-0007: when Clerk's local state says "signed out" but the server still
// holds a session for this client (resume flicker, a stale client after a
// slow cold start, or a sign-in attempt answered with `session_exists`),
// re-fetch the client from Clerk and re-activate its session. This is the
// in-app equivalent of quitting and reopening the app, which was the only
// way out before.
//
// Resolves true when a session was found and activated.
export async function recoverSession(
  clerk: RecoverableClerk,
): Promise<boolean> {
  try {
    await clerk.client?.reload()
  } catch {
    // Offline or flaky — fall through and try with what we have.
  }
  const client = clerk.client
  if (!client) return false
  const session =
    client.activeSessions.find((s) => s.id === client.lastActiveSessionId) ??
    client.activeSessions[0] ??
    client.sessions[0]
  if (!session) return false
  await clerk.setActive({ session: session.id })
  return true
}

// Clerk answers a sign-in attempt with this code when the client already
// holds a live session — i.e. we were never really signed out.
export function isSessionExistsError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null || !('errors' in e)) return false
  const errors: unknown = (e as { errors?: unknown }).errors
  return (
    Array.isArray(errors) &&
    errors.some(
      (err: unknown) =>
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: unknown }).code === 'session_exists',
    )
  )
}
