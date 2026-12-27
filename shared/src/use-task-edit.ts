import { useCallback, useEffect, useState } from 'react'

import { useTaskForEdit } from './queries'
import { mergeTaskEdits, sameTaskInput, taskToInput } from './task-input'
import type { TaskInput } from './task-input'
import type { Task } from './types'

// One edit-page session for a task, shared by the web and mobile edit
// screens so both handle fresh server data the same way (ADR-0005).
//
// - Opening the page refetches the task (useTaskForEdit), but the cached
//   copy renders immediately; `isRefreshing` is true until the fresh copy
//   lands, for a subtle "syncing" hint.
// - `seed` is the task the form was filled from, and `formKey` changes
//   whenever the form should be refilled: the page keys TaskForm on it.
// - While the form is pristine (the form reports it through `setDirty`),
//   newer server data refills it, both the open-time refetch and later
//   polls. Once the user has changed anything, the form is never refilled.
// - `resolveSubmit` turns the form's values into what to save: a
//   three-way merge against the latest server copy, so fields the user
//   didn't touch take the server's current values instead of the
//   possibly stale ones the form was filled with.
export function useTaskEditSession(id: string) {
  const query = useTaskForEdit(id)
  const latest = query.data
  const [seed, setSeed] = useState<Task | undefined>(latest)
  const [formKey, setFormKey] = useState(0)
  const [dirty, setDirty] = useState(false)

  // Adjust state while rendering (not in an effect) so a refill never
  // paints one frame of the old values.
  if (latest && latest !== seed) {
    if (!seed || seed.id !== latest.id) {
      // First data, or the route moved to another task: start over.
      setSeed(latest)
      setFormKey((k) => k + 1)
      if (dirty) setDirty(false)
    } else if (!dirty) {
      setSeed(latest)
      // Timer ticks and other fields the form doesn't show don't refill.
      if (!sameTaskInput(seed, latest)) setFormKey((k) => k + 1)
    }
  }

  const resolveSubmit = useCallback(
    (edited: TaskInput): TaskInput =>
      seed && latest && seed.id === latest.id && seed !== latest
        ? mergeTaskEdits(taskToInput(seed), edited, taskToInput(latest))
        : edited,
    [seed, latest],
  )

  return {
    query,
    seed,
    formKey,
    setDirty,
    // The open-time refetch only, not every background poll.
    isRefreshing: query.isFetching && !query.isFetchedAfterMount,
    resolveSubmit,
  }
}

// For TaskForm (web and mobile): reports whether the form's values differ
// from the ones it mounted with. `values` is any JSON-serializable
// snapshot of the form state, including drafts (a half-typed subtask) and
// open pickers, so a refill never wipes something the user is mid-way
// through. Changing a value and changing it back counts as pristine.
export function useReportDirty(
  values: unknown,
  onDirtyChange: ((dirty: boolean) => void) | undefined,
) {
  const snapshot = JSON.stringify(values)
  const [initial] = useState(snapshot)
  const dirty = snapshot !== initial
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
}
