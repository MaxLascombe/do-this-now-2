import {
  TaskNotFoundError,
  completeTask,
  getHistory,
  snoozeTask,
  unsnoozeTask,
} from '../lib/actions'
import {
  GoalNameTakenError,
  GoalNotFoundError,
  createGoal,
  listGoals,
  setTaskGoals,
  updateGoal,
} from '../lib/goals'
import { getProgressToday } from '../lib/progress'
import { getSelection } from '../lib/selection'
import { getSnoozeBaseline } from '../lib/snooze-stats'
import { getStats } from '../lib/stats'
import { withoutClock } from '../lib/timer'
import { getTimeBreakdown } from '../lib/time-breakdown'
import {
  createTask,
  getTask,
  listTasks,
  listTopTasks,
  updateTask,
} from '../lib/tasks'
import type { McpDeps } from './tools'

export const serverDeps: McpDeps = {
  listTasks,
  listTopTasks,
  getTask,
  // Writes from MCP / AI tools aren't the user using the app, so they start
  // or resume no clock (ADR-0009, clock keeper); a running clock that loses
  // its task still carries on as Between Time.
  createTask: (...a) => withoutClock(() => createTask(...a)),
  updateTask: (...a) => withoutClock(() => updateTask(...a)),
  completeTask: (userId, id, tz) =>
    withoutClock(() => completeTask(userId, id, tz)),
  snoozeTask: (userId, id, allSubtasks) =>
    withoutClock(() => snoozeTask(userId, id, allSubtasks)),
  unsnoozeTask: (userId, id) => withoutClock(() => unsnoozeTask(userId, id)),
  getSelection,
  getStats,
  getSnoozeBaseline,
  getHistory,
  getTimeBreakdown,
  getProgressToday,
  listGoals,
  createGoal,
  updateGoal,
  setTaskGoals,
  isNotFound: (e) => e instanceof TaskNotFoundError,
  isGoalError: (e) =>
    e instanceof GoalNotFoundError || e instanceof GoalNameTakenError,
}
