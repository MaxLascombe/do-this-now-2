import {
  UNCLASSIFIED,
  isClassified,
  pickableGoals,
  toggleLink,
} from '@dtn/shared/goals'
import { useGoals } from '@dtn/shared/queries'
import type { ReactNode } from 'react'
import type { TaskLink } from '@dtn/shared/goals'

// What the task is for: one Goal, or Upkeep, or nothing. Never required. A
// render prop because "not classified" shows in the field's label row.
export const GoalPicker = ({
  link,
  onChange,
  children,
}: {
  link: TaskLink
  onChange: (link: TaskLink) => void
  children: (chips: ReactNode, trailing: string | undefined) => ReactNode
}) => {
  const { data: goals = [] } = useGoals()
  const chip = (key: string, label: string, pick: TaskLink) => {
    const active = link.goalId === pick.goalId && link.upkeep === pick.upkeep
    return (
      <button
        key={key}
        type="button"
        aria-pressed={active}
        onClick={() => onChange(toggleLink(link, pick))}
        className={
          'max-w-full truncate rounded-full border px-3 py-1.5 text-sm transition-colors ' +
          (active
            ? 'border-zinc-100 bg-zinc-100 text-zinc-900'
            : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-100')
        }
      >
        {label}
      </button>
    )
  }
  return children(
    <div className="flex flex-wrap gap-1.5 font-mono">
      {pickableGoals(goals, link).map((g) =>
        chip(g.id, g.name, { goalId: g.id, upkeep: false }),
      )}
      {chip('upkeep', 'Upkeep', { ...UNCLASSIFIED, upkeep: true })}
    </div>,
    isClassified(link) ? undefined : 'not classified',
  )
}
