import { createFileRoute } from '@tanstack/react-router'

import { handleMcp } from '../../server/mcp/endpoint'

// Remote MCP endpoint (Streamable HTTP, stateless) for Claude connectors; auth is a Clerk OAuth access token.
export const Route = createFileRoute('/api/mcp')({
  server: {
    handlers: {
      GET: ({ request }) => handleMcp(request),
      POST: ({ request }) => handleMcp(request),
      DELETE: ({ request }) => handleMcp(request),
      OPTIONS: ({ request }) => handleMcp(request),
    },
  },
})
