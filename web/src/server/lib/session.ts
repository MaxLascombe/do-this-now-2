import { auth } from '@clerk/tanstack-react-start/server'

import { azpAllowed, parseAuthorizedParties } from './clerk-config'

export async function authedUserId(): Promise<string | null> {
  const { userId, sessionClaims } = await auth()
  if (!userId) return null
  const parties = parseAuthorizedParties(process.env.CLERK_AUTHORIZED_PARTIES)
  return azpAllowed(sessionClaims.azp, parties) ? userId : null
}
