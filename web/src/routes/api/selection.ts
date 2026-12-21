import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'

import { unselect } from '../../server/lib/actions'
import { getSelection } from '../../server/lib/selection'
import {
  getTzFromRequest,
  stopOptsFromRequest,
  withAuth,
} from '../../server/lib/http'

export const Route = createFileRoute('/api/selection')({
  server: {
    handlers: {
      GET: withAuth(async ({ userId, request }) =>
        json(await getSelection(userId, getTzFromRequest(request))),
      ),
      DELETE: withAuth(async ({ userId, request }) =>
        json(await unselect(userId, stopOptsFromRequest(request))),
      ),
    },
  },
})
