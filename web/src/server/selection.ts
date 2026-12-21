import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { requireUserId } from './auth'
import { unselect as unselectLib } from './lib/actions'
import { getSelection as getSelectionLib } from './lib/selection'
import { v, validate } from './lib/validate'

// tzOffsetMin optional so a tab loaded before Jump Back In's visibility
// filter keeps working (resolved as UTC until it reloads).
export const getSelection = createServerFn({ method: 'GET' })
  .inputValidator(
    validate(z.object({ tzOffsetMin: v.tzOffsetMin.optional() }).optional()),
  )
  .handler(async ({ data }) =>
    getSelectionLib(await requireUserId(), data?.tzOffsetMin ?? 0),
  )

// tzOffsetMin/autoComplete optional so a tab loaded before server-side auto-complete keeps completing client-side only.
export const unselect = createServerFn({ method: 'POST' })
  .inputValidator(
    validate(
      z
        .object({
          tzOffsetMin: v.tzOffsetMin.optional(),
          autoComplete: z.boolean().optional(),
        })
        .optional(),
    ),
  )
  .handler(async ({ data }) =>
    unselectLib(await requireUserId(), {
      tzOffsetMin: data?.tzOffsetMin ?? 0,
      autoComplete: data?.autoComplete ?? false,
    }),
  )
