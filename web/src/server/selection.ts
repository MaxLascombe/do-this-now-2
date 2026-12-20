import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { requireUserId } from './auth'
import { unselect as unselectLib } from './lib/actions'
import { getSelection as getSelectionLib } from './lib/selection'
import { v, validate } from './lib/validate'

export const getSelection = createServerFn({ method: 'GET' }).handler(
  async () => getSelectionLib(await requireUserId()),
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
