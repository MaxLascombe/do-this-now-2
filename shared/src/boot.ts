// Clerk's getToken() awaits "ready" with no timeout; these turn a stuck load into a visible error.

export type ClerkLoadStatus = 'loading' | 'ready' | 'degraded' | 'error'

export const CLERK_LOAD_TIMEOUT_MS = 15_000
export const TOKEN_TIMEOUT_MS = 15_000

export type BootFailure = 'clerk_failed' | 'clerk_timeout'

export function bootFailure({
  status,
  elapsedMs,
  online = true,
  timeoutMs = CLERK_LOAD_TIMEOUT_MS,
}: {
  status: ClerkLoadStatus | undefined
  elapsedMs: number
  online?: boolean
  timeoutMs?: number
}): BootFailure | null {
  if (status === 'ready' || status === 'degraded') return null
  // Offline launches keep showing cached data (offline mode), so only an online failure is an error.
  if (!online) return null
  if (status === 'error') return 'clerk_failed'
  return elapsedMs >= timeoutMs ? 'clerk_timeout' : null
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}
