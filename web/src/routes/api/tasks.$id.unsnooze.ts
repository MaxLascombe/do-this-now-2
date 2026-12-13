import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { z } from 'zod'

import { TaskNotFoundError, unsnoozeTask } from '../../server/lib/actions'
import {
  invalid,
  notFound,
  readJsonBody,
  withAuth,
} from '../../server/lib/http'

type Params = { id: string }

const idSchema = z.string().uuid()
const bodySchema = z
  .object({ reselect: z.boolean().optional(), undo: z.boolean().optional() })
  .optional()
  .default({})

export const Route = createFileRoute('/api/tasks/$id/unsnooze')({
  server: {
    handlers: {
      POST: withAuth<Params>(async ({ userId, params, request }) => {
        if (!idSchema.safeParse(params.id).success) return notFound()
        const parsed = bodySchema.safeParse(await readJsonBody(request))
        if (!parsed.success) return invalid(parsed.error.flatten())
        try {
          return json(
            await unsnoozeTask(
              userId,
              params.id,
              parsed.data.reselect ?? false,
              parsed.data.undo ?? false,
            ),
          )
        } catch (e) {
          if (e instanceof TaskNotFoundError) return notFound()
          throw e
        }
      }),
    },
  },
})
