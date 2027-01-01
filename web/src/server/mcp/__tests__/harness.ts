import { vi } from 'vitest'

import { aggregateTimeBreakdown } from '../../lib/time-breakdown-aggregate'
import { createMcpEndpoint } from '../handler'
import type {
  BreakdownPeriod,
  TimeBreakdown,
} from '../../lib/time-breakdown-aggregate'
import type { McpDeps } from '../tools'
import type { Goal } from '@dtn/shared/goals'
import type { HistoryEntry, Task } from '@dtn/shared/types'

// pk_test_ + base64("example.clerk.accounts.dev$"): a well-formed key for a made-up instance.
export const PUBLISHABLE_KEY = `pk_test_${Buffer.from('example.clerk.accounts.dev$').toString('base64')}`
export const ORIGIN = 'https://dtn.example.com'
export const MCP_URL = `${ORIGIN}/api/mcp`
export const GOOD_TOKEN = 'oat_good'
export const NO_SCOPE_TOKEN = 'oat_noscope'

export function fakeClerkClient(userId = 'user_mcp') {
  const authenticateRequest = vi.fn(
    async (request: Request, _opts: Record<string, unknown>) => {
      const token = request.headers
        .get('authorization')
        ?.replace(/^Bearer /, '')
      if (token !== GOOD_TOKEN && token !== NO_SCOPE_TOKEN) {
        return {
          isAuthenticated: false,
          reason: 'token-invalid',
          message: 'Invalid token',
          toAuth: () => null,
        }
      }
      const scopes = token === GOOD_TOKEN ? ['profile', 'email'] : ['openid']
      return {
        isAuthenticated: true,
        toAuth: () => ({
          isAuthenticated: true,
          tokenType: 'oauth_token',
          clientId: 'client_claude',
          scopes,
          userId,
          id: 'oat_123',
          subject: userId,
          getToken: async () => token,
        }),
      }
    },
  )
  return { authenticateRequest }
}

export function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: 'user_mcp',
    title: 'Write report',
    emoji: '📝',
    due: '2026-12-15',
    dueTime: null,
    strictDeadline: false,
    canDoEarly: true,
    surface: 'anytime',
    repeat: 'No Repeat',
    repeatInterval: 1,
    repeatUnit: 'day',
    repeatWeekdays: [false, false, false, false, false, false, false],
    timeFrame: 30,
    timekeeperId: null,
    timeframeType: 'fluid',
    rolling: false,
    repeatExceptions: [],
    repeatUntil: null,
    timerStartedAt: null,
    timerAccumulatedSeconds: 0,
    measurementCount: 0,
    snooze: null,
    snoozeCount: 0,
    subtasks: [],
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  }
}

export class NotFound extends Error {}

export function fakeDeps(tasks: Array<Task> = [makeTask()]) {
  const store = new Map(tasks.map((t) => [t.id, t]))
  const deps = {
    listTasks: vi.fn(async () => [...store.values()]),
    listTopTasks: vi.fn(async () => [...store.values()]),
    getTask: vi.fn(async (_u: string, id: string) => store.get(id) ?? null),
    createTask: vi.fn(async (userId: string, input) => {
      const task = makeTask({
        ...input,
        id: '22222222-2222-4222-8222-222222222222',
        userId,
      })
      store.set(task.id, task)
      return task
    }),
    updateTask: vi.fn(async (_u: string, id: string, input) => {
      const prior = store.get(id)
      if (!prior) return null
      const task = { ...prior, ...input }
      store.set(id, task)
      return task
    }),
    completeTask: vi.fn(async (_u: string, id: string) => {
      if (!store.has(id)) throw new NotFound()
      store.delete(id)
      return { advanced: false, historyId: 'h1' }
    }),
    snoozeTask: vi.fn(async (_u: string, id: string) => {
      const prior = store.get(id)
      if (!prior) throw new NotFound()
      store.set(id, {
        ...prior,
        snooze: new Date(Date.now() + 3600e3).toISOString(),
      })
      return { scope: 'task' as const }
    }),
    unsnoozeTask: vi.fn(async (_u: string, id: string) => {
      const prior = store.get(id)
      if (!prior) throw new NotFound()
      const task = { ...prior, snooze: null }
      store.set(id, task)
      return task
    }),
    getSelection: vi.fn(async () => ({
      selectedTaskId: null as string | null,
    })),
    getStats: vi.fn(async () => ({ currentStreak: 3, snoozesThisWeek: 2 })),
    getSnoozeBaseline: vi.fn(async () => ({
      typicalSnoozes: 1 as number | null,
    })),
    getHistory: vi.fn(async (): Promise<Array<HistoryEntry>> => []),
    getTimeBreakdown: vi.fn(
      async (
        _u: string,
        period: BreakdownPeriod,
        limit: number,
      ): Promise<TimeBreakdown> =>
        aggregateTimeBreakdown(
          { rows: [], liveTasks: [], snoozes: [], goals: [] },
          period,
          limit,
        ),
    ),
    getProgressToday: vi.fn(async () => ({ done: 30, todo: 60, streak: 3 })),
    listGoals: vi.fn(async (): Promise<Array<Goal>> => []),
    createGoal: vi.fn(async (_u: string, name: string) => ({
      id: '33333333-3333-4333-8333-333333333333',
      name,
      archived: false,
    })),
    updateGoal: vi.fn(async (_u: string, id: string, patch) => ({
      id,
      name: 'Goal A',
      archived: false,
      ...patch,
    })),
    setTaskLinks: vi.fn(async (_u: string, links) => ({
      live: links.map((l: { taskId: string }) => l.taskId),
      finished: [] as Array<string>,
      notFound: [] as Array<string>,
    })),
    isGoalError: () => false,
    isNotFound: (e: unknown) => e instanceof NotFound,
  } satisfies McpDeps
  return { deps, store }
}

export function makeEndpoint(deps: McpDeps, clerk = fakeClerkClient()) {
  const endpoint = createMcpEndpoint({
    deps,
    env: {
      CLERK_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
      CLERK_SECRET_KEY: 'sk_test_unused',
    },
    auth: { clerkClient: clerk as never },
  })
  return { endpoint, clerk }
}

// Responses come back as JSON or as a one-event SSE stream depending on the protocol era.
export async function readRpc(response: Response): Promise<unknown> {
  const text = await response.text()
  const data = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('')
  return JSON.parse(data)
}

let nextId = 1
export async function rpc(
  endpoint: (r: Request) => Promise<Response>,
  method: string,
  params: Record<string, unknown> = {},
  token: string | null = GOOD_TOKEN,
) {
  const response = await endpoint(
    new Request(MCP_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    }),
  )
  return response
}

export async function callTool(
  endpoint: (r: Request) => Promise<Response>,
  name: string,
  args: Record<string, unknown> = {},
) {
  const response = await rpc(endpoint, 'tools/call', { name, arguments: args })
  const body = (await readRpc(response)) as {
    result?: {
      isError?: boolean
      content: Array<{ text: string }>
      structuredContent?: any
    }
    error?: { message: string }
  }
  if (body.error) throw new Error(`JSON-RPC error: ${body.error.message}`)
  const result = body.result!
  return {
    isError: result.isError === true,
    text: result.content[0]?.text ?? '',
    data: result.structuredContent,
  }
}
