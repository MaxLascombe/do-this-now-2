import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { z } from 'zod'

import { invalid, readJsonBody, withAuth } from '../../server/lib/http'
import { applyBetweenAction } from '../../server/lib/timer'

// Between Time's controls (ADR-0009): the same verbs as a task timer.
const actionSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('start') }),
    z.object({ kind: z.literal('pause') }),
    z.object({ kind: z.literal('add'), seconds: z.number().finite() }),
    z.object({ kind: z.literal('reset') }),
  ])
  .and(z.object({ at: z.string().datetime().optional() }))

export const Route = createFileRoute('/api/selection/between')({
  server: {
    handlers: {
      POST: withAuth(async ({ userId, request }) => {
        const candidate = await readJsonBody(request)
        if (candidate === undefined)
          return invalid({ formErrors: ['Body must be JSON.'] })
        const parsed = actionSchema.safeParse(candidate)
        if (!parsed.success) return invalid(parsed.error.flatten())
        return json(await applyBetweenAction(userId, parsed.data))
      }),
    },
  },
})
