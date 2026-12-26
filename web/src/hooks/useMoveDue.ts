import { startOfToday } from '@dtn/shared/day-index'
import {
  movedMessage,
  planDueMove,
  planDueTimeMove,
  timeSetMessage,
} from '@dtn/shared/due-picker'
import { newSafeDate } from '@dtn/shared/helpers'
import { useUpdateTask } from '@dtn/shared/queries'
import { useUndo } from '@dtn/shared/undo'
import { useToast } from '../components/ToastProvider'
import type { TaskInput } from '@dtn/shared/task-input'
import type { Task } from '@dtn/shared/types'

// Saves from the Quick Due Picker through the normal edit path (undo entry,
// clock rule), then toasts with Undo. A date move the task's Repeat until
// forbids never leaves the device: its error shows in the toast instead.
export function useMoveDue() {
  const update = useUpdateTask()
  const toast = useToast()
  const undo = useUndo()

  // mutateAsync, not mutate's callbacks: the picker (often the whole row,
  // once the task re-sorts or leaves Top Tasks) unmounts before the save
  // lands, and per-call callbacks die with it. The promise doesn't.
  const save = (
    task: Task,
    input: TaskInput,
    message: (saved: Task) => string,
  ) =>
    update
      .mutateAsync({ id: task.id, input })
      .then((saved) =>
        toast({
          message: message(saved),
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

  const moveDate = (task: Task, date: Date) => {
    const plan = planDueMove(task, date)
    if (!plan.ok) {
      toast({ message: plan.error })
      return
    }
    // The server has the last word on where it landed (Except).
    void save(task, plan.input, (saved) =>
      movedMessage(
        saved.due ? newSafeDate(saved.due) : plan.landsOn,
        startOfToday(),
      ),
    )
  }

  const setTime = (task: Task, time: string | null) => {
    void save(task, planDueTimeMove(task, time), () =>
      timeSetMessage(newSafeDate(task.due), time, startOfToday()),
    )
  }

  return { moveDate, setTime }
}
