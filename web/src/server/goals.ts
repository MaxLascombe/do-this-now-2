import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { goalCreateSchema, goalUpdateSchema } from '@dtn/shared/goals'

import { requireUserId } from './auth'
import * as goalsLib from './lib/goals'
import { getGoalTime as goalTimeLib } from './lib/time-breakdown'
import { v, validate } from './lib/validate'

export const listGoals = createServerFn({ method: 'GET' }).handler(async () =>
  goalsLib.listGoals(await requireUserId()),
)

export const createGoal = createServerFn({ method: 'POST' })
  .inputValidator(validate(goalCreateSchema))
  .handler(async ({ data }) =>
    goalsLib.createGoal(await requireUserId(), data.name),
  )

export const updateGoal = createServerFn({ method: 'POST' })
  .inputValidator(validate(z.object({ id: v.id, patch: goalUpdateSchema })))
  .handler(async ({ data }) =>
    goalsLib.updateGoal(await requireUserId(), data.id, data.patch),
  )

export const getGoalTime = createServerFn({ method: 'GET' })
  .inputValidator(validate(z.object({ tzOffsetMin: v.tzOffsetMin })))
  .handler(async ({ data }) =>
    goalTimeLib(await requireUserId(), data.tzOffsetMin),
  )
