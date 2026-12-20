import { authedUserId } from './lib/session'

export async function requireUserId(): Promise<string> {
  const userId = await authedUserId()
  if (!userId) throw new Error('Not authenticated')
  return userId
}
