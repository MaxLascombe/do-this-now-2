import { GOAL_TIME_DAYS, MAX_GOAL_NAME, goalPageRows } from '@dtn/shared/goals'
import {
  useAllTasks,
  useCreateGoal,
  useGoalTime,
  useGoals,
  useUpdateGoal,
} from '@dtn/shared/queries'
import { minutesToHours } from '@dtn/shared/time'
import { useUndo } from '@dtn/shared/undo'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'

import { ErrorState } from '../components/ErrorState'
import { KeyHints } from '../components/KeyHints'
import { MobileChrome } from '../components/MobileChrome'
import { PageHeading } from '../components/PageHeading'
import { Skeleton } from '../components/Skeleton'
import { RowMenu } from '../components/TaskRow'
import { useToast } from '../components/ToastProvider'
import { TopBar } from '../components/TopBar'
import useKeyAction from '../hooks/useKeyAction'
import { SHORTCUTS as S, bind } from '../lib/shortcuts'
import type { GoalRow } from '@dtn/shared/goals'

export const Route = createFileRoute('/goals')({
  head: () => ({ meta: [{ title: 'Goals · Do This Now' }] }),
  component: Goals,
})

export function Goals() {
  const navigate = useNavigate()
  const [sheetOpen, setSheetOpen] = useState(false)
  const goals = useGoals()

  useKeyAction([
    bind(S.home, () => navigate({ to: '/' })),
    bind(S.now, () => navigate({ to: '/' })),
    bind(S.tasks, () => navigate({ to: '/tasks' })),
    bind(S.newTask, () => navigate({ to: '/new-task' })),
    bind(S.history, () => navigate({ to: '/history' })),
    bind(S.stats, () => navigate({ to: '/stats' })),
  ])

  return (
    <div className="flex min-h-screen flex-col">
      <TopBar />
      <MobileChrome
        sheetOpen={sheetOpen}
        onOpenSheet={() => setSheetOpen(true)}
        onCloseSheet={() => setSheetOpen(false)}
      />

      <div className="px-5 pt-2 pb-6 md:px-10">
        <Link
          to="/stats"
          className="mb-3 inline-block font-mono text-xs text-zinc-500 md:hidden"
        >
          ‹ Stats
        </Link>
        <PageHeading eyebrow={`last ${GOAL_TIME_DAYS} days`}>Goals</PageHeading>
      </div>

      <div className="flex-1 px-5 pb-28 md:px-10 md:pb-24">
        <div className="mx-auto flex max-w-2xl flex-col gap-3">
          {goals.data ? (
            <GoalList />
          ) : goals.isError ? (
            <ErrorState
              message="Couldn't load your goals."
              onRetry={() => goals.refetch()}
            />
          ) : (
            <div
              className="flex flex-col gap-3"
              role="status"
              aria-label="Loading goals"
            >
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-24 w-full rounded-2xl" />
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="fixed right-10 bottom-6 left-10 hidden md:block">
        <KeyHints items={[['Esc', 'home']]} />
      </div>
    </div>
  )
}

function GoalList() {
  const { data: goals = [] } = useGoals()
  const time = useGoalTime()
  const { data: tasks } = useAllTasks()
  const create = useCreateGoal()
  const update = useUpdateGoal()
  const undoStack = useUndo()
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const { rows, archived } = goalPageRows(goals, time.data, tasks)

  const setArchived = (row: GoalRow, value: boolean) => {
    if (!row.goal) return
    update.mutate(
      { id: row.goal.id, archived: value },
      {
        onSuccess: () =>
          toast({
            message: `${value ? 'Archived' : 'Restored'} '${row.name}'`,
            actionLabel: 'Undo',
            onAction: () => void undoStack.undoLast(),
          }),
        onError: (e) => toast({ message: e.message }),
      },
    )
  }

  const card = (row: GoalRow) =>
    row.goal && renaming === row.key ? (
      <NameForm
        key={row.key}
        initial={row.name}
        label={`New name for ${row.name}`}
        submitLabel="Rename"
        onSubmit={(name) =>
          update.mutateAsync({ id: row.key, name }).then(() => undefined)
        }
        onClose={() => setRenaming(null)}
      />
    ) : (
      <GoalCard
        key={row.key}
        row={row}
        timeFailed={time.isError && !time.data}
        onRename={() => setRenaming(row.key)}
        onArchive={(value) => setArchived(row, value)}
      />
    )

  return (
    <>
      {rows.map(card)}

      {adding ? (
        <NameForm
          initial=""
          label="Name of the new goal"
          submitLabel="Add"
          onSubmit={(name) => create.mutateAsync(name).then(() => undefined)}
          onClose={() => setAdding(false)}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="rounded-2xl border border-dashed border-zinc-700 px-4 py-3 text-left font-mono text-sm text-zinc-500 transition-colors hover:border-zinc-500 hover:text-zinc-200"
        >
          + Add a goal
        </button>
      )}

      {archived.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((s) => !s)}
            className="self-start py-2 font-mono text-xs text-zinc-500 hover:text-zinc-200"
          >
            <span aria-hidden="true">{showArchived ? '▾' : '▸'}</span>{' '}
            {archived.length} archived
          </button>
          {showArchived && archived.map(card)}
        </>
      )}
    </>
  )
}

function GoalCard({
  row,
  timeFailed,
  onRename,
  onArchive,
}: {
  row: GoalRow
  timeFailed: boolean
  onRename: () => void
  onArchive: (archived: boolean) => void
}) {
  const { goal } = row
  const figures =
    row.minutes === null
      ? timeFailed
        ? "couldn't load time"
        : '…'
      : `${minutesToHours(row.minutes)} · ${Math.round(row.percent)}%`
  return (
    <div
      data-testid={`goal-${row.key}`}
      className={
        'flex flex-col gap-2 rounded-2xl border border-zinc-800 px-4 py-3.5 font-mono ' +
        (row.key === 'unclassified' ? 'border-dashed' : 'bg-zinc-900/60')
      }
    >
      <div className="flex min-h-7 items-center justify-between gap-3 text-sm">
        <span
          className={
            'min-w-0 break-words ' +
            (goal?.archived ? 'text-zinc-400' : 'text-zinc-50')
          }
        >
          {row.name}
        </span>
        <span className="flex shrink-0 items-center gap-3">
          <span className="text-xs text-zinc-500 tabular-nums">{figures}</span>
          {goal && (
            <RowMenu
              items={[
                { label: 'Rename', onClick: onRename },
                goal.archived
                  ? { label: 'Restore', onClick: () => onArchive(false) }
                  : { label: 'Archive', onClick: () => onArchive(true) },
              ]}
            />
          )}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
        <div
          className="h-full"
          style={{
            width: `${row.percent}%`,
            backgroundColor:
              goal && !goal.archived
                ? '#34d399'
                : row.key === 'unclassified'
                  ? '#52525b'
                  : '#71717a',
          }}
        />
      </div>
      <div className="text-xs text-zinc-500">{row.detail}</div>
    </div>
  )
}

function NameForm({
  initial,
  label,
  submitLabel,
  onSubmit,
  onClose,
}: {
  initial: string
  label: string
  submitLabel: string
  onSubmit: (name: string) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const trimmed = name.trim()

  const submit = async () => {
    if (!trimmed || saving) return
    if (trimmed === initial) return onClose()
    setSaving(true)
    setError(null)
    try {
      await onSubmit(trimmed)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.")
      setSaving(false)
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      className="flex flex-col gap-2 rounded-2xl border border-zinc-600 bg-zinc-900/60 px-4 py-3 font-mono"
    >
      <div className="flex items-center gap-2">
        <input
          autoFocus
          aria-label={label}
          placeholder="What you want your time to go toward"
          value={name}
          maxLength={MAX_GOAL_NAME}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
          className="min-w-0 flex-1 bg-transparent text-base text-zinc-50 outline-none placeholder:text-zinc-600 md:text-sm"
        />
        <button
          type="submit"
          disabled={!trimmed || saving}
          className="rounded-full bg-zinc-100 px-3 py-1.5 text-xs text-zinc-900 disabled:opacity-40"
        >
          {submitLabel}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-1 py-1.5 text-xs text-zinc-500 hover:text-zinc-200"
        >
          Cancel
        </button>
      </div>
      {error && (
        <div role="alert" className="text-xs text-rose-400">
          {error}
        </div>
      )}
    </form>
  )
}
