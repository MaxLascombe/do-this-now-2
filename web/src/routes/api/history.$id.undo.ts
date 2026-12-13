import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { z } from 'zod'

import { TaskNotFoundError, uncompleteTask } from '../../server/lib/actions'
import {
  getTzFromRequest,
  invalid,
  notFound,
  readJsonBody,
  withAuth,
} from '../../server/lib/http'

const bodySchema = z
  .object({ reselect: z.boolean().optional() })
  .optional()
  .default({})

export const Route = createFileRoute('/api/history/$id/undo')({
  server: {
    handlers: {
      POST: withAuth<{ id: string }>(async ({ userId, params, request }) => {
        const parsed = bodySchema.safeParse(await readJsonBody(request))
        if (!parsed.success) return invalid(parsed.error.flatten())
        try {
          return json(
            await uncompleteTask(
              userId,
              params.id,
              getTzFromRequest(request),
              parsed.data.reselect ?? false,
            ),
          )
        } catch (err) {
          if (err instanceof TaskNotFoundError) return notFound(err.message)
          throw err
        }
      }),
    },
  },
})
