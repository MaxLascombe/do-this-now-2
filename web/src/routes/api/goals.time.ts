import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'

import { getTzFromRequest, withAuth } from '../../server/lib/http'
import { getGoalTime } from '../../server/lib/time-breakdown'

export const Route = createFileRoute('/api/goals/time')({
  server: {
    handlers: {
      GET: withAuth(async ({ userId, request }) =>
        json(await getGoalTime(userId, getTzFromRequest(request))),
      ),
    },
  },
})
