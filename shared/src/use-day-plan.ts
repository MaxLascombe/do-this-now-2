import { useCallback } from 'react'

import { buildDayPlan, type DayPlan } from './day-plan'
import { dateString } from './helpers'
import {
  useHistory,
  useProgressToday,
  useSelection,
  useTask,
  useTopTasks,
} from './queries'
import type { Task } from './types'

// The Day Plan from live data; null until everything it needs has loaded.
export function useDayPlan(now: Date): {
  plan: DayPlan | null
  isError: boolean
  refetch: () => Promise<unknown>
} {
  const top = useTopTasks()
  const progress = useProgressToday()
  const selection = useSelection()
  const history = useHistory(dateString(now))
  // The Selected Task (and a Child's Keeper) may not be a Top Task, so each
  // falls back to its own fetch, as on Home.
  const inTop = (id: string) => top.data?.find((t) => t.id === id)
  const selectedId = selection.data?.selectedTaskId ?? ''
  const selectedQuery = useTask(selectedId)
  const selected = selectedId
    ? (inTop(selectedId) ?? selectedQuery.data ?? null)
    : null
  const keeperId = selected?.timekeeperId ?? ''
  const keeperQuery = useTask(keeperId)
  const keeper = keeperId ? (inTop(keeperId) ?? keeperQuery.data ?? null) : null

  // Wait for these so the blocks don't reshuffle a moment after they appear;
  // if one fails, the ranked order still stands.
  const loading =
    history.isLoading ||
    selection.isLoading ||
    (!selected && selectedQuery.isLoading) ||
    (!keeper && keeperQuery.isLoading)

  const plan =
    top.data && progress.data && !loading
      ? buildDayPlan({
          tasks: top.data,
          current: [selected, keeper].filter((t): t is Task => t !== null),
          history: history.data,
          progress: progress.data,
          now,
        })
      : null

  const refetchTop = top.refetch
  const refetchProgress = progress.refetch
  const refetchSelection = selection.refetch
  const refetchHistory = history.refetch
  const refetch = useCallback(
    () =>
      Promise.all([
        refetchTop(),
        refetchProgress(),
        refetchSelection(),
        refetchHistory(),
      ]),
    [refetchTop, refetchProgress, refetchSelection, refetchHistory],
  )
  return { plan, isError: top.isError || progress.isError, refetch }
}
