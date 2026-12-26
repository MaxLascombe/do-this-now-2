import {
  formatDueLabel,
  formatRepeat,
  formatSnoozeCount,
} from '@dtn/shared/format'
import { newSafeDate } from '@dtn/shared/helpers'
import { useSnoozeBaseline } from '@dtn/shared/queries'
import { withRepeatExceptionsLabel } from '@dtn/shared/repeat-exceptions'
import { isStuck } from '@dtn/shared/stuck'
import { minutesToHours } from '@dtn/shared/time'
import { useTimeSpentLabel } from '@dtn/shared/use-time-spent'
import { memo, useEffect, useId, useRef, useState } from 'react'
import { DueButton } from './DuePicker'
import type { ReactNode } from 'react'
import type { Task } from '@dtn/shared/types'

const OVERDUE = '#fb7185'

export type RowMenuItem = {
  label: string
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  title?: string
}

// The row's overflow menu (⋯) — holds the secondary actions (Edit, Delete) so
// the row keeps only its primary buttons. Escape is captured so it closes the
// menu rather than firing the page's Escape shortcut.
export const RowMenu = ({ items }: { items: Array<RowMenuItem> }) => {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More actions"
        title="More actions"
        className={
          'shrink-0 rounded-full border px-3 py-1.5 font-mono text-xs leading-none transition-colors ' +
          (open
            ? 'border-zinc-600 text-zinc-100'
            : 'border-zinc-800 text-zinc-400 hover:border-zinc-600 hover:text-zinc-100')
        }
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1 min-w-[7.5rem] overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 py-1 shadow-xl shadow-black/60"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                setOpen(false)
                item.onClick()
              }}
              className={
                'block w-full px-3 py-2 text-left font-mono text-xs transition-colors hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ' +
                (item.danger
                  ? 'text-rose-400 hover:text-rose-300'
                  : 'text-zinc-300 hover:text-zinc-100')
              }
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// A compact inline action for a task row (Done / Snooze / Edit / Delete …).
// Shared so Home's Top Tasks and the Tasks list render identical buttons.
export const RowAction = ({
  label,
  icon,
  onClick,
  disabled,
  title,
}: {
  // The label survives as the accessible name when an icon renders.
  label: string
  icon?: ReactNode
  onClick: () => void
  disabled?: boolean
  title?: string
}) => (
  <button
    type="button"
    disabled={disabled}
    title={title ?? (icon ? label : undefined)}
    aria-label={label}
    onClick={onClick}
    className={
      'flex shrink-0 items-center justify-center rounded-full border border-zinc-800 font-mono text-xs text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-zinc-800 disabled:hover:text-zinc-400 ' +
      (icon ? 'px-2.5 py-2' : 'px-3 py-1.5')
    }
  >
    {icon ?? label}
  </button>
)

// A single task as a rectangle: emoji + title + chips on a clickable body,
// with an optional inline `actions` cluster (buttons) to the right. `rank`
// prints a leading number (its focus-jump key); `selected` draws the keyboard
// cursor's ring. Callers that pass no `actions` get a plain clickable row.
const TaskRowBase = ({
  task,
  selected = false,
  dim = false,
  kbd,
  rank,
  centerActions = false,
  actions,
  onClick,
  onMouseEnter,
  emphasizeTimeSpent = false,
  dueEditable = true,
}: {
  // The due label opens the Quick Due Picker; off for snapshots.
  dueEditable?: boolean
  task: Task
  // Tasks page "By time spent": the time-spent chip (always shown when the
  // timer is non-zero) is the sort key, so it reads brighter.
  emphasizeTimeSpent?: boolean
  selected?: boolean
  dim?: boolean
  kbd?: string
  rank?: number
  // Home's top-three on small screens: centered action pills (md+ keeps
  // the side-by-side right-aligned cluster).
  centerActions?: boolean
  actions?: ReactNode
  onClick?: () => void
  onMouseEnter?: () => void
}) => {
  const titleId = useId()
  const metaId = useId()
  const subtaskCount = task.subtasks.length
  const doneCount = task.subtasks.filter((s) => s.done).length
  const dueLabel = formatDueLabel(task.due, task.dueTime)
  // Stuck (shared/src/stuck.ts): the Zz chip turns amber; the Focus View
  // carries the full nudge with its ways out.
  const typicalSnoozes = useSnoozeBaseline().data?.typicalSnoozes ?? null
  const stuck = isStuck(task, typicalSnoozes)
  const repeatLabel = withRepeatExceptionsLabel(
    formatRepeat(
      task.repeat,
      task.repeatInterval,
      task.repeatUnit,
      task.repeatWeekdays,
      task.rolling ?? false,
      task.repeatUntil ?? null,
    ),
    task.repeatExceptions,
  )
  const snoozeLabel = formatSnoozeCount(task.snoozeCount)
  // The timer's value, coarse ("1h05 spent"); '' for an untouched task.
  const timeSpentLabel = useTimeSpentLabel(task)
  const isOverdue = (() => {
    try {
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const dueDate = newSafeDate(task.due)
      return dueDate.getTime() < today.getTime()
    } catch {
      return false
    }
  })()

  return (
    // Narrow screens stack: the task on one line, its actions on the next —
    // both still inside the one box. Side-by-side from md up, where there's
    // room for the buttons without crushing the title.
    <div
      className={
        'flex w-full flex-col rounded-2xl border bg-zinc-900/60 transition-colors md:flex-row md:items-center md:gap-2 md:pr-3 ' +
        (selected
          ? 'border-zinc-400 ring-1 ring-zinc-400/60'
          : 'border-zinc-800 hover:border-zinc-700 hover:bg-zinc-900') +
        (dim ? ' opacity-70' : '')
      }
    >
      {/* The row body is one big button stretched under its content, so the
          due date can be a real button of its own (no button-in-button). The
          content ignores the pointer; only the due label takes clicks. */}
      <div
        onMouseEnter={onMouseEnter}
        className="relative flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left font-mono md:pr-0"
      >
        <button
          type="button"
          onClick={onClick}
          aria-labelledby={titleId}
          aria-describedby={metaId}
          className="absolute inset-0 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-400"
        />
        {rank != null && (
          <span
            className="pointer-events-none hidden w-4 shrink-0 text-center text-sm tabular-nums text-zinc-600 md:inline-block"
            aria-hidden="true"
          >
            {rank}
          </span>
        )}
        <span className="pointer-events-none relative text-2xl leading-none">
          <span aria-hidden="true">{task.emoji}</span>
          {task.timerStartedAt && (
            <span
              className="absolute -top-1 -right-1 h-2 w-2 rounded-full"
              style={{
                background: '#34d399',
                boxShadow: '0 0 6px rgba(52,211,153,0.7)',
                animation: 'pulse 1.4s ease-in-out infinite',
              }}
              role="img"
              aria-label="Timer running"
              title="Timer running"
            />
          )}
        </span>
        <div className="pointer-events-none min-w-0 flex-1">
          <div
            id={titleId}
            className="truncate font-mono text-zinc-100"
            style={{ fontSize: '1.1rem', lineHeight: 1.15 }}
          >
            {task.title}
          </div>
          <div
            id={metaId}
            className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-zinc-500"
          >
            {timeSpentLabel && (
              <span
                className={
                  'tabular-nums' + (emphasizeTimeSpent ? ' text-zinc-300' : '')
                }
              >
                {timeSpentLabel}
              </span>
            )}
            {dueLabel &&
              (dueEditable ? (
                <DueButton
                  task={task}
                  label={dueLabel}
                  overdue={isOverdue}
                  className="pointer-events-auto relative z-10"
                />
              ) : (
                <span
                  title={isOverdue ? 'Overdue' : undefined}
                  style={isOverdue ? { color: OVERDUE } : undefined}
                >
                  {dueLabel}
                </span>
              ))}
            {task.timeFrame ? (
              <span>{minutesToHours(task.timeFrame)}</span>
            ) : null}
            {repeatLabel && (
              <span>
                <span aria-hidden="true">↻ </span>
                {repeatLabel}
              </span>
            )}
            {subtaskCount > 0 && (
              <span
                className="tabular-nums"
                aria-label={`${doneCount} of ${subtaskCount} ${subtaskCount === 1 ? 'subtask' : 'subtasks'} done`}
              >
                ☐ {doneCount}/{subtaskCount}
              </span>
            )}
            {snoozeLabel && (
              <span
                className={'tabular-nums' + (stuck ? ' text-amber-200' : '')}
                title={stuck ? `${snoozeLabel} — stuck` : snoozeLabel}
                aria-label={stuck ? `${snoozeLabel}, stuck` : snoozeLabel}
              >
                Zz {task.snoozeCount}
              </span>
            )}
            {task.tags.map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </div>
        </div>
        {kbd && (
          <kbd className="pointer-events-none rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-bold text-zinc-300 tabular-nums">
            {kbd}
          </kbd>
        )}
      </div>
      {actions && (
        <div
          className={
            'flex shrink-0 items-center gap-2 px-4 pb-3 md:justify-start md:px-0 md:pb-0 ' +
            (centerActions ? 'justify-center' : '')
          }
        >
          {actions}
        </div>
      )}
    </div>
  )
}

export const TaskRow = memo(TaskRowBase)
