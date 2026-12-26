import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'

import { getSnoozeBaseline } from '../../server/lib/snooze-stats'
import { withAuth } from '../../server/lib/http'

// GET /api/snooze-baseline → { typicalSnoozes } (Stuck-task nudge)
export const Route = createFileRoute('/api/snooze-baseline')({
  server: {
    handlers: {
      GET: withAuth(async ({ userId }) =>
        json(await getSnoozeBaseline(userId)),
      ),
    },
  },
})
