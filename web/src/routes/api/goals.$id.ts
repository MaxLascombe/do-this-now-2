import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'

import { goalUpdateSchema } from '@dtn/shared/goals'

import {
  GoalNameTakenError,
  GoalNotFoundError,
  updateGoal,
} from '../../server/lib/goals'
import {
  errorJson,
  invalid,
  notFound,
  readJsonBody,
  withAuth,
} from '../../server/lib/http'
import { v } from '../../server/lib/validate'

type Params = { id: string }

export const Route = createFileRoute('/api/goals/$id')({
  server: {
    handlers: {
      PATCH: withAuth<Params>(async ({ userId, params, request }) => {
        if (!v.id.safeParse(params.id).success) return notFound()
        const body = await readJsonBody(request)
        if (body === undefined) return invalid('malformed JSON body')
        const parsed = goalUpdateSchema.safeParse(body)
        if (!parsed.success) return invalid(parsed.error.issues)
        try {
          return json(await updateGoal(userId, params.id, parsed.data))
        } catch (e) {
          if (e instanceof GoalNotFoundError) return notFound(e.message)
          if (e instanceof GoalNameTakenError)
            return errorJson({ code: 'conflict', message: e.message }, 409)
          throw e
        }
      }),
    },
  },
})
