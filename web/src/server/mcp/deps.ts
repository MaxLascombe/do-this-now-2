import {
  TaskNotFoundError,
  completeTask,
  getHistory,
  snoozeTask,
  unsnoozeTask,
} from '../lib/actions'
import { getProgressToday } from '../lib/progress'
import { getSelection } from '../lib/selection'
import { getStats } from '../lib/stats'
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
  createTask,
  updateTask,
  completeTask: (userId, id, tz) => completeTask(userId, id, tz),
  snoozeTask: (userId, id, allSubtasks) => snoozeTask(userId, id, allSubtasks),
  unsnoozeTask: (userId, id) => unsnoozeTask(userId, id),
  getSelection,
  getStats,
  getHistory,
  getProgressToday,
  isNotFound: (e) => e instanceof TaskNotFoundError,
}
