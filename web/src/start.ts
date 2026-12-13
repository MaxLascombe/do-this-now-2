import { clerkMiddleware } from '@clerk/tanstack-react-start/server'
import { createStart } from '@tanstack/react-start'

import {
  clerkKeyProblems,
  clerkMiddlewareOptions,
} from './server/lib/clerk-config'

if (typeof window === 'undefined') {
  for (const problem of clerkKeyProblems(process.env)) {
    console.error(`[clerk] ${problem}`)
  }
}

export const startInstance = createStart(() => ({
  requestMiddleware: [
    clerkMiddleware(() => clerkMiddlewareOptions(process.env)),
  ],
}))
