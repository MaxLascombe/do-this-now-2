import { startOfToday } from '@dtn/shared/day-index'
import { movedMessage, planDueMove } from '@dtn/shared/due-picker'
import { newSafeDate } from '@dtn/shared/helpers'
import { useUpdateTask } from '@dtn/shared/queries'
import { useUndo } from '@dtn/shared/undo'
import { useToast } from '../components/ToastProvider'
import type { Task } from '@dtn/shared/types'

// Saves a new due date from the Quick Due Picker: one update through the
// normal edit path (so the undo entry and the clock rule come with it),
// then "Moved to Mon Dec 28" with Undo. A move the task's Repeat until
// forbids never leaves the device: its error shows in the toast instead.
export function useMoveDue() {
  const update = useUpdateTask()
  const toast = useToast()
  const undo = useUndo()

  return (task: Task, date: Date) => {
    const plan = planDueMove(task, date)
    if (!plan.ok) {
      toast({ message: plan.error })
      return
    }
    // mutateAsync, not mutate's callbacks: the picker (often the whole row,
    // once the task re-sorts or leaves Top Tasks) unmounts before the save
    // lands, and per-call callbacks die with it. The promise doesn't.
    update
      .mutateAsync({ id: task.id, input: plan.input })
      .then((saved) =>
        toast({
          // The server has the last word on where it landed (Except).
          message: movedMessage(
            saved.due ? newSafeDate(saved.due) : plan.landsOn,
            startOfToday(),
          ),
          actionLabel: 'Undo',
          onAction: () => void undo.undoLast(),
        }),
      )
      .catch((e: unknown) =>
        toast({
          message:
            e instanceof Error && e.message ? e.message : "Couldn't move it",
        }),
      )
  }
}
