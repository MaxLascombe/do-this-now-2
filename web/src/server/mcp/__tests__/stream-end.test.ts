import { describe, expect, it } from 'vitest'

import { GOOD_TOKEN, MCP_URL, fakeDeps, makeEndpoint } from './harness'

const MODERN = '2026-07-28'
const LEGACY = '2025-06-18'
const META = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
}

// Vercel bills (and finally kills at 300s) a function until its response body ends.
async function readUntilEnd(response: Response, ms = 1000): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`body still open after ${ms}ms: ${text}`)),
      ms,
    )
  })
  try {
    await Promise.race([
      (async () => {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) return
          text += decoder.decode(value, { stream: true })
        }
      })(),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
    await reader.cancel().catch(() => {})
  }
  return text
}

function post(
  method: string,
  params: Record<string, unknown> | undefined,
  headers: Record<string, string>,
  id: number | null = 1,
) {
  const { deps } = fakeDeps()
  const { endpoint } = makeEndpoint(deps)
  return endpoint(
    new Request(MCP_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${GOOD_TOKEN}`,
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(id === null ? {} : { id }),
        method,
        ...(params ? { params } : {}),
      }),
    }),
  )
}

const modern = (method: string, extra: Record<string, string> = {}) => ({
  'mcp-protocol-version': MODERN,
  'mcp-method': method,
  ...extra,
})

describe('MCP responses end', () => {
  it.each([
    [
      'initialize',
      {
        protocolVersion: LEGACY,
        capabilities: {},
        clientInfo: { name: 'c', version: '1' },
      },
    ],
    ['tools/list', {}],
    ['tools/call', { name: 'get_stats', arguments: {} }],
  ])('2025-era %s', async (method, params) => {
    const response = await post(method, params, {
      'mcp-protocol-version': LEGACY,
    })
    expect(response.status).toBe(200)
    expect(await readUntilEnd(response)).toContain('"result"')
  })

  it('2025-era notification', async () => {
    const response = await post(
      'notifications/initialized',
      undefined,
      { 'mcp-protocol-version': LEGACY },
      null,
    )
    expect(response.status).toBe(202)
    await readUntilEnd(response)
  })

  it('modern tools/call', async () => {
    const response = await post(
      'tools/call',
      { name: 'get_stats', arguments: {}, _meta: META },
      modern('tools/call', { 'mcp-name': 'get_stats' }),
    )
    expect(response.status).toBe(200)
    expect(await readUntilEnd(response)).toContain('"result"')
  })

  it('modern subscriptions/listen acknowledges and completes instead of holding the stream open', async () => {
    const response = await post(
      'subscriptions/listen',
      { notifications: { toolsListChanged: true }, _meta: META },
      modern('subscriptions/listen'),
    )
    expect(response.status).toBe(200)
    const text = await readUntilEnd(response)
    expect(text).toContain('notifications/subscriptions/acknowledged')
    expect(text).toContain('"resultType":"complete"')
  })
})
