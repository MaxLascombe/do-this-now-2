import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { z } from 'zod'

import { keepClock } from '../../server/lib/clock'
import {
  getTzFromRequest,
  invalid,
  readJsonBody,
  withAuth,
} from '../../server/lib/http'

// The clock keeper (ADR-0009): mobile calls this on any touch with no clock
// running, on foreground, and when the open editor changes.
const bodySchema = z.object({ editingTaskId: z.string().uuid().nullable() })

export const Route = createFileRoute('/api/selection/clock')({
  server: {
    handlers: {
      POST: withAuth(async ({ userId, request }) => {
        const candidate = await readJsonBody(request)
        if (candidate === undefined)
          return invalid({ formErrors: ['Body must be JSON.'] })
        const parsed = bodySchema.safeParse(candidate)
        if (!parsed.success) return invalid(parsed.error.flatten())
        return json(
          await keepClock(
            userId,
            parsed.data.editingTaskId,
            getTzFromRequest(request),
          ),
        )
      }),
    },
  },
})
