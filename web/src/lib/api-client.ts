import { ApiError } from '@dtn/shared/api-client'
import { getTzOffsetMin } from '@dtn/shared/time'

import * as actionFns from '../server/actions'
import * as goalFns from '../server/goals'
import * as progressFns from '../server/progress'
import * as selectionFns from '../server/selection'
import * as settingsFns from '../server/settings'
import * as statsFns from '../server/stats'
import * as taskFns from '../server/tasks'
import type { ApiClient } from '@dtn/shared/api-client'

const notFound = (id: string) =>
  new ApiError({
    code: 'not_found',
    status: 404,
    message: `Task ${id} not found`,
  })

export const webApiClient: ApiClient = {
  tasks: {
    list: () => taskFns.listTasks(),
    listTop: () =>
      taskFns.listTopTasks({ data: { tzOffsetMin: getTzOffsetMin() } }),
    get: async (id) => {
      const t = await taskFns.getTask({ data: { id } })
      if (!t) throw notFound(id)
      return t
    },
    create: (input) => taskFns.createTask({ data: input }),
    update: async (id, input) => {
      const t = await taskFns.updateTask({ data: { id, input } })
      if (!t) throw notFound(id)
      return t
    },
    delete: (id) => taskFns.deleteTask({ data: { id } }),
    complete: (id, opts) =>
      actionFns.completeTask({
        data: {
          id,
          tzOffsetMin: getTzOffsetMin(),
          countMeasurement: opts?.countMeasurement,
          keepSelection: opts?.keepSelection,
          flow: opts?.flow,
        },
      }),
    snooze: (id, opts) =>
      actionFns.snoozeTask({
        data: {
          id,
          allSubtasks: opts?.allSubtasks ?? false,
          flow: opts?.flow,
          tzOffsetMin: getTzOffsetMin(),
        },
      }),
    unsnooze: (id, opts) =>
      actionFns.unsnoozeTask({
        data: { id, reselect: opts?.reselect, undo: opts?.undo },
      }),
    snoozeMany: (ids) => actionFns.snoozeManyTasks({ data: { ids } }),
    suggestEmojis: (title) => taskFns.suggestEmojis({ data: { title } }),
    timer: (id, action) =>
      actionFns.taskTimer({
        data: {
          id,
          action,
          tzOffsetMin: getTzOffsetMin(),
          autoComplete: true,
        },
      }),
  },
  selection: {
    get: () =>
      selectionFns.getSelection({ data: { tzOffsetMin: getTzOffsetMin() } }),
    unselect: () =>
      selectionFns.unselect({
        data: { tzOffsetMin: getTzOffsetMin(), autoComplete: true },
      }),
    between: (action) => actionFns.betweenTimer({ data: { action } }),
    keepClock: (editingTaskId) =>
      selectionFns.keepClock({
        data: { editingTaskId, tzOffsetMin: getTzOffsetMin() },
      }),
  },
  history: {
    forDate: (date) =>
      actionFns.getHistory({
        data: { date, tzOffsetMin: getTzOffsetMin() },
      }),
    undo: (historyId, opts) =>
      actionFns.uncompleteTask({
        data: {
          historyId,
          tzOffsetMin: getTzOffsetMin(),
          reselect: opts?.reselect,
        },
      }),
  },
  progress: {
    today: () =>
      progressFns.getProgressToday({
        data: { tzOffsetMin: getTzOffsetMin() },
      }),
    recap: () =>
      progressFns.getProgressRecap({
        data: { tzOffsetMin: getTzOffsetMin() },
      }),
  },
  goals: {
    list: () => goalFns.listGoals(),
    create: (name) => goalFns.createGoal({ data: { name } }),
    update: (id, patch) => goalFns.updateGoal({ data: { id, patch } }),
    time: () =>
      goalFns.getGoalTime({ data: { tzOffsetMin: getTzOffsetMin() } }),
  },
  settings: {
    get: () => settingsFns.getSettings(),
    update: (input) => settingsFns.updateSettings({ data: input }),
  },
  stats: {
    get: () => statsFns.getStats({ data: { tzOffsetMin: getTzOffsetMin() } }),
    snoozeBaseline: () => statsFns.getSnoozeBaseline(),
  },
}
