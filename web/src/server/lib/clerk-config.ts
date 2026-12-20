type Env = Record<string, string | undefined>

export type ClerkInstance = 'test' | 'live'

export function clerkInstanceOf(key: string | undefined): ClerkInstance | null {
  if (!key) return null
  if (/^(pk|sk)_test_/.test(key)) return 'test'
  if (/^(pk|sk)_live_/.test(key)) return 'live'
  return null
}

// Comma-separated origins, e.g. "https://dothisnow.maxlascombe.com,http://localhost:3000".
export function parseAuthorizedParties(
  raw: string | undefined,
): Array<string> | undefined {
  const parties = (raw ?? '')
    .split(',')
    .map((p) => p.trim().replace(/\/+$/, ''))
    .filter((p) => p.length > 0)
  return parties.length > 0 ? parties : undefined
}

export function clerkKeyProblems(env: Env): Array<string> {
  const pk = env.VITE_CLERK_PUBLISHABLE_KEY ?? env.CLERK_PUBLISHABLE_KEY
  const sk = env.CLERK_SECRET_KEY
  const pkInstance = clerkInstanceOf(pk)
  const skInstance = clerkInstanceOf(sk)
  const problems: Array<string> = []
  if (!pk) problems.push('VITE_CLERK_PUBLISHABLE_KEY is not set')
  if (!sk) problems.push('CLERK_SECRET_KEY is not set')
  if (pkInstance && skInstance && pkInstance !== skInstance) {
    problems.push(
      `Clerk publishable key is ${pkInstance} but secret key is ${skInstance}; they must come from the same instance`,
    )
  }
  if (
    env.VERCEL_ENV === 'production' &&
    (pkInstance === 'test' || skInstance === 'test')
  ) {
    problems.push('Production deploy is using Clerk development (test) keys')
  }
  return problems
}

// Clerk's own check rejects tokens with no azp, which is every native-app token, so we check azp ourselves.
export function clerkMiddlewareOptions(_env: Env) {
  return {}
}

// A token with an azp must name an allowed origin; one without (native app) passes.
export function azpAllowed(
  azp: unknown,
  parties: Array<string> | undefined,
): boolean {
  if (!parties || azp === undefined || azp === null || azp === '') return true
  return typeof azp === 'string' && parties.includes(azp.replace(/\/+$/, ''))
}
