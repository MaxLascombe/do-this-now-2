import { waitUntil } from '@vercel/functions'

import { serverDeps } from './deps'
import { createMcpEndpoint } from './handler'

let endpoint: ReturnType<typeof createMcpEndpoint> | null = null

// One endpoint per function instance; it also answers the protected-resource metadata URL.
export function handleMcp(request: Request): Promise<Response> {
  endpoint ??= createMcpEndpoint({
    deps: serverDeps,
    env: process.env,
    waitUntil,
  })
  return endpoint(request)
}
