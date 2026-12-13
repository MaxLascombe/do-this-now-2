import type { useClerk } from '@clerk/clerk-expo'

type Clerk = ReturnType<typeof useClerk>

// ADR-0007: when Clerk's local state says "signed out" but the server still
// holds a session for this client (resume flicker, a stale client after a
// slow cold start, or a sign-in attempt answered with `session_exists`),
// re-fetch the client from Clerk and re-activate its session. This is the
// in-app equivalent of quitting and reopening the app, which was the only
// way out before.
//
// Resolves true when a session was found and activated.
export async function recoverSession(clerk: Clerk): Promise<boolean> {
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
  const errors = (e as { errors?: { code?: string }[] }).errors
  return !!errors?.some((err) => err.code === 'session_exists')
}
