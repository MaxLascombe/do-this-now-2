import {
  useDeleteTask,
  useTaskForEdit,
  useUpdateTask,
} from '@dtn/shared/queries'
import { useTaskEditSession } from '@dtn/shared/use-task-edit'
import { useUndo } from '@dtn/shared/undo'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useState } from 'react'

import { useConfirm } from '../components/ConfirmProvider'
import { useToast } from '../components/ToastProvider'
import { ErrorState } from '../components/ErrorState'
import { MobileChrome } from '../components/MobileChrome'
import { PageHeading } from '../components/PageHeading'
import { Skeleton } from '../components/Skeleton'
import TaskForm from '../components/TaskForm'
import { TimerWidget } from '../components/TimerWidget'
import { TopBar } from '../components/TopBar'

export const Route = createFileRoute('/tasks/$id/edit')({
  head: () => ({ meta: [{ title: 'Edit Task · Do This Now' }] }),
  // ?focus=subtasks|due — opened from the Stuck-task nudge.
  validateSearch: (s: Record<string, unknown>): { focus?: 'subtasks' | 'due' } =>
    s.focus === 'subtasks' || s.focus === 'due' ? { focus: s.focus } : {},
  component: EditTask,
})

function EditTask() {
  const { id } = Route.useParams()
  const { focus } = Route.useSearch()
  const router = useRouter()
  // Refetches on open; the form refills with fresh data until the user
  // changes something, and a save merges over the latest server copy.
  const edit = useTaskEditSession(id)
  const taskQuery = edit.query
  const mutation = useUpdateTask()
  const deleteMutation = useDeleteTask()
  const undoStack = useUndo()
  const confirm = useConfirm()
  const toast = useToast()
  const [sheetOpen, setSheetOpen] = useState(false)

  const task = taskQuery.data
  const seed = edit.seed
  // If this is a 0-time-frame child, its timer state actually lives on
  // the keeper. Load the keeper so the widget displays + mutates the
  // right row. Plain tasks just use their own row.
  const keeperQuery = useTaskForEdit(task?.timekeeperId ?? '')
  const timerTask = task?.timekeeperId ? keeperQuery.data : task

  if (taskQuery.isPending || !task || !seed) {
    return (
      <div className="flex min-h-screen flex-col">
        <TopBar />
        <MobileChrome
          sheetOpen={sheetOpen}
          onOpenSheet={() => setSheetOpen(true)}
          onCloseSheet={() => setSheetOpen(false)}
        />
        {taskQuery.isPending ? (
          <div
            className="mx-auto w-full max-w-2xl space-y-6 px-5 pt-2 pb-12 md:px-10"
            role="status"
            aria-label="Loading task"
          >
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-20 w-full rounded-2xl" />
            <Skeleton className="h-72 w-full rounded-2xl" />
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center">
            {taskQuery.isError ? (
              <ErrorState
                message="Couldn't load this task."
                onRetry={() => taskQuery.refetch()}
              />
            ) : (
              <ErrorState message="Task not found." />
            )}
          </div>
        )}
      </div>
    )
  }

  const onDelete = async () => {
    const ok = await confirm({
      message: `Are you sure you want to delete '${task.title}'?`,
      confirmLabel: 'Delete',
    })
    if (!ok) return
    deleteMutation.mutate(task.id, {
      onSuccess: () => {
        router.history.back()
        toast({
          message: `Deleted '${task.title}'`,
          actionLabel: 'Undo',
          onAction: () => void undoStack.undoLast(),
        })
      },
    })
  }

  return (
    <div className="flex min-h-screen flex-col">
      <TopBar />
      <MobileChrome
        sheetOpen={sheetOpen}
        onOpenSheet={() => setSheetOpen(true)}
        onCloseSheet={() => setSheetOpen(false)}
      />

      <div className="flex items-end justify-between px-5 pt-2 pb-6 md:px-10">
        <PageHeading
          eyebrow={
            <>
              editing task
              {edit.isRefreshing && (
                <span role="status" className="animate-pulse">
                  {' '}
                  · syncing
                </span>
              )}
            </>
          }
        >
          Edit task
        </PageHeading>
        <button
          type="button"
          onClick={() => router.history.back()}
          className="hidden items-center gap-2 rounded-full border border-zinc-800 px-3 py-1.5 font-mono text-sm text-zinc-400 hover:bg-zinc-900 hover:text-zinc-50 md:flex"
        >
          <span>←</span>
          <span>Back</span>
          <kbd className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-[10px] font-bold text-zinc-300">
            Esc
          </kbd>
        </button>
      </div>

      {timerTask && (
        <div className="mx-auto w-full max-w-2xl px-5 pb-6 md:px-10">
          <TimerWidget
            task={timerTask}
            actionId={id}
            plannedMinutes={timerTask.timeFrame}
            compact
          />
        </div>
      )}

      <TaskForm
        key={edit.formKey}
        title={seed.title}
        emoji={seed.emoji}
        due={seed.due}
        dueTime={seed.dueTime}
        strictDeadline={seed.strictDeadline}
        canDoEarly={seed.canDoEarly}
        surface={seed.surface}
        repeat={seed.repeat}
        repeatInterval={seed.repeatInterval}
        repeatUnit={seed.repeatUnit}
        repeatWeekdays={seed.repeatWeekdays}
        timeFrame={seed.timeFrame}
        timekeeperId={seed.timekeeperId}
        timeframeType={seed.timeframeType}
        rolling={seed.rolling ?? false}
        repeatExceptions={seed.repeatExceptions ?? []}
        repeatUntil={seed.repeatUntil ?? null}
        goalId={seed.goalId}
        upkeep={seed.upkeep}
        subtasks={seed.subtasks}
        initialFocus={focus}
        isEdit
        taskId={id}
        isSaving={mutation.isPending}
        errorMessage={mutation.error?.message ?? null}
        onCancel={() => router.history.back()}
        onDelete={onDelete}
        onDirtyChange={edit.setDirty}
        submitForm={(input) =>
          mutation.mutate(
            { id, input: edit.resolveSubmit(input) },
            { onSuccess: () => router.history.back() },
          )
        }
      />
    </div>
  )
}
