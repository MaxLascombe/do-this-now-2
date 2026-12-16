import { createFileRoute } from '@tanstack/react-router'

import { authorizationServerMetadataResponse } from '../../server/mcp/handler'

export const Route = createFileRoute('/.well-known/oauth-authorization-server')(
  {
    server: {
      handlers: {
        GET: () => authorizationServerMetadataResponse(process.env),
      },
    },
  },
)
