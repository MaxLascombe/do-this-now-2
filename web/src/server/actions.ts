import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { requireUserId } from './auth'
import * as actionsLib from './lib/actions'
import { applyBetweenAction, applyTimerAction } from './lib/timer'
import { v, validate } from './lib/validate'

export const completeTask = createServerFn({ method: 'POST' })
  .inputValidator(
    validate(
      z.object({
        id: v.id,
        tzOffsetMin: v.tzOffsetMin,
        countMeasurement: z.boolean().optional(),
        keepSelection: z.boolean().optional(),
        flow: z.boolean().optional(),
      }),
    ),
  )
  .handler(async ({ data }) =>
    actionsLib.completeTask(
      await requireUserId(),
      data.id,
      data.tzOffsetMin,
      data.countMeasurement ?? true,
      data.keepSelection ?? false,
      data.flow ?? false,
    ),
  )

export const uncompleteTask = createServerFn({ method: 'POST' })
  .inputValidator(
    validate(
      z.object({
        historyId: v.id,
        tzOffsetMin: v.tzOffsetMin,
        reselect: z.boolean().optional(),
      }),
    ),
  )
  .handler(async ({ data }) =>
    actionsLib.uncompleteTask(
      await requireUserId(),
      data.historyId,
      data.tzOffsetMin,
      data.reselect ?? false,
    ),
  )

export const snoozeTask = createServerFn({ method: 'POST' })
  .inputValidator(
    validate(
      z.object({
        id: v.id,
        allSubtasks: z.boolean().optional(),
        flow: z.boolean().optional(),
        tzOffsetMin: v.tzOffsetMin.optional(),
      }),
    ),
  )
  .handler(async ({ data }) =>
    actionsLib.snoozeTask(
      await requireUserId(),
      data.id,
      data.allSubtasks ?? false,
      data.flow ? { tzOffsetMin: data.tzOffsetMin ?? 0 } : undefined,
    ),
  )

export const unsnoozeTask = createServerFn({ method: 'POST' })
  .inputValidator(
    validate(
      z.object({
        id: v.id,
        reselect: z.boolean().optional(),
        undo: z.boolean().optional(),
      }),
    ),
  )
  .handler(async ({ data }) =>
    actionsLib.unsnoozeTask(
      await requireUserId(),
      data.id,
      data.reselect ?? false,
      data.undo ?? false,
    ),
  )

export const snoozeManyTasks = createServerFn({ method: 'POST' })
  .inputValidator(validate(z.object({ ids: z.array(v.id).max(500) })))
  .handler(async ({ data }) =>
    actionsLib.snoozeManyTasks(await requireUserId(), data.ids),
  )

const timerActionSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('start') }),
    z.object({ kind: z.literal('pause') }),
    z.object({ kind: z.literal('add'), seconds: z.number().finite() }),
    z.object({ kind: z.literal('reset') }),
  ])
  .and(z.object({ at: z.string().datetime().optional() }))

export const taskTimer = createServerFn({ method: 'POST' })
  .inputValidator(
    validate(
      z.object({
        id: v.id,
        action: timerActionSchema,
        tzOffsetMin: v.tzOffsetMin.optional(),
        autoComplete: z.boolean().optional(),
      }),
    ),
  )
  .handler(async ({ data }) =>
    applyTimerAction(await requireUserId(), data.id, data.action, {
      tzOffsetMin: data.tzOffsetMin ?? 0,
      autoComplete: data.autoComplete ?? false,
    }),
  )

// Between Time's own controls (ADR-0009) — same verbs as a task timer.
export const betweenTimer = createServerFn({ method: 'POST' })
  .inputValidator(validate(z.object({ action: timerActionSchema })))
  .handler(async ({ data }) =>
    applyBetweenAction(await requireUserId(), data.action),
  )

export const getHistory = createServerFn({ method: 'GET' })
  .inputValidator(
    validate(z.object({ date: v.ymd, tzOffsetMin: v.tzOffsetMin })),
  )
  .handler(async ({ data }) =>
    actionsLib.getHistory(
      await requireUserId(),
      data.date,
      data.tzOffsetMin,
    ),
  )
