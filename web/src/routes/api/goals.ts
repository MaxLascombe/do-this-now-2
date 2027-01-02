import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'

import { goalCreateSchema } from '@dtn/shared/goals'

import {
  GoalNameTakenError,
  createGoal,
  listGoals,
} from '../../server/lib/goals'
import {
  errorJson,
  invalid,
  readJsonBody,
  withAuth,
} from '../../server/lib/http'

export const Route = createFileRoute('/api/goals')({
  server: {
    handlers: {
      GET: withAuth(async ({ userId }) => json(await listGoals(userId))),
      POST: withAuth(async ({ userId, request }) => {
        const body = await readJsonBody(request)
        if (body === undefined) return invalid('malformed JSON body')
        const parsed = goalCreateSchema.safeParse(body)
        if (!parsed.success) return invalid(parsed.error.issues)
        try {
          return json(await createGoal(userId, parsed.data.name))
        } catch (e) {
          if (e instanceof GoalNameTakenError)
            return errorJson({ code: 'conflict', message: e.message }, 409)
          throw e
        }
      }),
    },
  },
})
