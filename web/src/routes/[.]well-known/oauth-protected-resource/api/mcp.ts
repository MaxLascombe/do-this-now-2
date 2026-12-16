import { createFileRoute } from '@tanstack/react-router'

import { handleMcp } from '../../../../server/mcp/endpoint'

// RFC 9728 protected-resource metadata for /api/mcp; the MCP endpoint's auth wrapper serves it.
export const Route = createFileRoute(
  '/.well-known/oauth-protected-resource/api/mcp',
)({
  server: {
    handlers: {
      GET: ({ request }) => handleMcp(request),
      HEAD: ({ request }) => handleMcp(request),
      OPTIONS: ({ request }) => handleMcp(request),
    },
  },
})
