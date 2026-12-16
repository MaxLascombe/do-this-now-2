import {
  clerkInstrumentHandler,
  fetchAuthorizationServerMetadata,
  isClerkAuthInfo,
} from '@clerk/mcp-tools/fetch'
import { createMcpHandler } from '@modelcontextprotocol/server'

import { createDtnMcpServer } from './tools'
import type { ClerkEnv, McpAuthOptions } from '@clerk/mcp-tools/fetch'
import type { AuthInfo } from '@modelcontextprotocol/server'
import type { McpDeps } from './tools'

type Env = Record<string, string | undefined>

export const MCP_PATH = '/api/mcp'
export const REQUIRED_SCOPES = ['profile', 'email'] as const

// MCP_RESOURCE_URLS pins the exact endpoint URLs (comma-separated); otherwise the request's own origin is used.
export function resourceUrlFor(request: Request, env: Env): string {
  const origin = new URL(request.url).origin
  const pinned = (env.MCP_RESOURCE_URLS ?? '')
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean)
  return (
    pinned.find((u) => new URL(u).origin === origin) ??
    pinned[0] ??
    `${origin}${MCP_PATH}`
  )
}

export function clerkEnvFrom(env: Env): ClerkEnv {
  return {
    CLERK_SECRET_KEY: env.CLERK_SECRET_KEY,
    CLERK_PUBLISHABLE_KEY:
      env.CLERK_PUBLISHABLE_KEY ?? env.VITE_CLERK_PUBLISHABLE_KEY,
    CLERK_JWT_KEY: env.CLERK_JWT_KEY,
    CLERK_API_URL: env.CLERK_API_URL,
  }
}

// The same Clerk user id the REST API's withAuth resolves, or null for anything that isn't a Clerk-verified token.
export function userIdFromAuthInfo(
  authInfo: AuthInfo | undefined,
): string | null {
  if (!isClerkAuthInfo(authInfo)) return null
  return authInfo.extra.userId || null
}

type Ctx = {
  waitUntil: (p: Promise<unknown>) => void
  passThroughOnException: () => void
}

export type McpEndpointOptions = {
  deps: McpDeps
  env: Env
  waitUntil?: (p: Promise<unknown>) => void
  // Test seam: replaces Clerk verification of the access token.
  auth?: Pick<McpAuthOptions<ClerkEnv, Ctx>, 'clerkClient'>
}

export function createMcpEndpoint(options: McpEndpointOptions) {
  const mcp = createMcpHandler(({ authInfo }) => {
    const userId = userIdFromAuthInfo(authInfo)
    if (!userId)
      throw new Error('MCP request reached the server without a Clerk user')
    return createDtnMcpServer(userId, options.deps)
  })

  const byResource = new Map<
    string,
    ReturnType<typeof clerkInstrumentHandler<ClerkEnv, Ctx>>
  >()
  const authed = (resourceUrl: string) => {
    let handler = byResource.get(resourceUrl)
    if (!handler) {
      handler = clerkInstrumentHandler<ClerkEnv, Ctx>(mcp, {
        resourceUrl,
        requiredScopes: [...REQUIRED_SCOPES],
        discoverable: false,
        reporting: false,
        ...options.auth,
      })
      byResource.set(resourceUrl, handler)
    }
    return handler
  }

  const ctx: Ctx = {
    waitUntil: options.waitUntil ?? ((p) => void p.catch(() => {})),
    passThroughOnException: () => {},
  }

  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return preflight(request)
    const response = await authed(resourceUrlFor(request, options.env))(
      request,
      clerkEnvFrom(options.env),
      ctx,
    )
    return withCors(response)
  }
}

const EXPOSED = 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version'

function preflight(request: Request): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        request.headers.get('access-control-request-headers') ??
        'Authorization, Content-Type, Accept, Last-Event-ID, Mcp-Session-Id, Mcp-Protocol-Version',
      'Access-Control-Max-Age': '86400',
    },
  })
}

// Tokens travel in the Authorization header, never cookies, so allowing any origin grants nothing extra.
function withCors(response: Response): Response {
  if (response.headers.has('Access-Control-Allow-Origin')) return response
  const headers = new Headers(response.headers)
  headers.set('Access-Control-Allow-Origin', '*')
  headers.set('Access-Control-Expose-Headers', EXPOSED)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

// For clients on the 2025-03-26 spec that look for the authorization server on the MCP server's own origin.
export async function authorizationServerMetadataResponse(
  env: Env,
): Promise<Response> {
  const publishableKey = clerkEnvFrom(env).CLERK_PUBLISHABLE_KEY
  if (!publishableKey) {
    return Response.json({ error: 'server_error' }, { status: 500 })
  }
  try {
    const metadata = await fetchAuthorizationServerMetadata({ publishableKey })
    return Response.json(metadata, {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600',
      },
    })
  } catch (e) {
    console.error(
      '[mcp] could not fetch Clerk authorization server metadata',
      e,
    )
    return Response.json({ error: 'server_error' }, { status: 502 })
  }
}
