import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'

import { getTzFromRequest, unauthenticated } from '../../server/lib/http'
import { authenticateDeviceToken } from '../../server/lib/lockscreen-auth'
import { runWithLockScreenOrigin } from '../../server/lib/lockscreen-origin'
import { applyLockScreenDone } from '../../server/lib/lockscreen-timer'

// Device-token-authed: the Lock Screen Timer's Done button. Like the
// Pause/Resume endpoint it never names a task — the server completes what
// the face shows — and returns the fresh state (null = end the activity).
export const Route = createFileRoute('/api/lockscreen/done')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const device = await authenticateDeviceToken(request)
        if (!device) return unauthenticated()
        const state = await runWithLockScreenOrigin(
          { deviceId: device.deviceId },
          () => applyLockScreenDone(device.userId, getTzFromRequest(request)),
        )
        return json({ state })
      },
    },
  },
})
