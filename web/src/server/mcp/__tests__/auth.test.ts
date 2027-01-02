import { describe, expect, it } from 'vitest'

import { resourceUrlFor, userIdFromAuthInfo } from '../handler'
import {
  GOOD_TOKEN,
  MCP_URL,
  NO_SCOPE_TOKEN,
  ORIGIN,
  callTool,
  fakeClerkClient,
  fakeDeps,
  makeEndpoint,
  readRpc,
  rpc,
} from './harness'

const METADATA_URL = `${ORIGIN}/.well-known/oauth-protected-resource/api/mcp`

describe('MCP endpoint auth', () => {
  it('challenges a request without a token and points at the resource metadata', async () => {
    const { endpoint } = makeEndpoint(fakeDeps().deps)
    const res = await rpc(endpoint, 'tools/list', {}, null)
    expect(res.status).toBe(401)
    const challenge = res.headers.get('www-authenticate') ?? ''
    expect(challenge).toContain(`resource_metadata="${METADATA_URL}"`)
    expect(challenge).toContain('scope="profile email"')
    expect(res.headers.get('access-control-expose-headers')).toContain(
      'WWW-Authenticate',
    )
  })

  it('rejects a token Clerk does not accept with invalid_token', async () => {
    const { endpoint } = makeEndpoint(fakeDeps().deps)
    const res = await rpc(endpoint, 'tools/list', {}, 'oat_forged')
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain(
      'error="invalid_token"',
    )
  })

  it('refuses a valid token that lacks the required scopes', async () => {
    const { endpoint } = makeEndpoint(fakeDeps().deps)
    const res = await rpc(endpoint, 'tools/list', {}, NO_SCOPE_TOKEN)
    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toContain('insufficient_scope')
  })

  it('verifies the token as a Clerk OAuth token for this resource', async () => {
    const { endpoint, clerk } = makeEndpoint(fakeDeps().deps)
    const res = await rpc(endpoint, 'tools/list', {}, GOOD_TOKEN)
    expect(res.status).toBe(200)
    const [request, opts] = clerk.authenticateRequest.mock.calls[0]
    expect(request.headers.get('authorization')).toBe(`Bearer ${GOOD_TOKEN}`)
    expect(opts).toEqual({ acceptsToken: 'oauth_token', audience: MCP_URL })
  })

  it("runs tools as the token's Clerk user", async () => {
    const { deps } = fakeDeps()
    const { endpoint } = makeEndpoint(deps, fakeClerkClient('user_from_token'))
    await callTool(endpoint, 'list_tasks')
    expect(deps.listTasks).toHaveBeenCalledWith('user_from_token')
  })

  it('serves RFC 9728 protected-resource metadata naming the Clerk instance', async () => {
    const { endpoint } = makeEndpoint(fakeDeps().deps)
    const res = await endpoint(new Request(METADATA_URL))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      resource: MCP_URL,
      authorization_servers: ['https://example.clerk.accounts.dev'],
      scopes_supported: ['profile', 'email'],
    })
  })

  it('answers the CORS preflight without auth', async () => {
    const { endpoint, clerk } = makeEndpoint(fakeDeps().deps)
    const res = await endpoint(new Request(MCP_URL, { method: 'OPTIONS' }))
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(clerk.authenticateRequest).not.toHaveBeenCalled()
  })

  it('lists every tool with read-only hints on the read tools', async () => {
    const { endpoint } = makeEndpoint(fakeDeps().deps)
    const body = (await readRpc(await rpc(endpoint, 'tools/list'))) as {
      result: {
        tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }>
      }
    }
    const hints = Object.fromEntries(
      body.result.tools.map((t) => [t.name, t.annotations.readOnlyHint]),
    )
    expect(hints).toEqual({
      what_to_do_now: true,
      list_tasks: true,
      get_task: true,
      get_stats: true,
      get_history: true,
      get_time_breakdown: true,
      list_goals: true,
      create_goal: false,
      update_goal: false,
      set_task_goals: false,
      get_progress_today: true,
      create_task: false,
      update_task: false,
      complete_task: false,
      snooze_task: false,
      unsnooze_task: false,
    })
  })
})

describe('resourceUrlFor', () => {
  const req = (url: string) => new Request(url)
  it('defaults to the request origin', () => {
    expect(resourceUrlFor(req('http://localhost:3100/api/mcp'), {})).toBe(
      'http://localhost:3100/api/mcp',
    )
  })
  it('prefers a pinned URL with the same origin', () => {
    const env = {
      MCP_RESOURCE_URLS:
        'https://a.example.com/api/mcp, https://b.example.com/api/mcp/',
    }
    expect(resourceUrlFor(req('https://b.example.com/api/mcp'), env)).toBe(
      'https://b.example.com/api/mcp',
    )
    expect(resourceUrlFor(req('https://other.vercel.app/api/mcp'), env)).toBe(
      'https://a.example.com/api/mcp',
    )
  })
})

describe('userIdFromAuthInfo', () => {
  it('returns null for auth info Clerk did not verify', () => {
    expect(userIdFromAuthInfo(undefined)).toBeNull()
    expect(
      userIdFromAuthInfo({
        token: 't',
        clientId: 'c',
        scopes: [],
        extra: { userId: 'user_x' },
      }),
    ).toBeNull()
  })
})
