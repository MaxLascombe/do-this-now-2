import { pickableGoals } from '@dtn/shared/goals'
import { useGoals } from '@dtn/shared/queries'
import type { ReactNode } from 'react'

// Picks the Goal the task serves. None picked means it serves none, so there's
// no chip for that; a second tap clears. Without goals there's nothing to pick,
// and the whole field (the render prop) stays out of the form.
export const GoalPicker = ({
  goalId,
  onChange,
  children,
}: {
  goalId: string | null | undefined
  onChange: (goalId: string | null) => void
  children: (chips: ReactNode) => ReactNode
}) => {
  const { data: goals = [] } = useGoals()
  const choices = pickableGoals(goals, goalId)
  if (choices.length === 0) return null
  return children(
    <div className="flex flex-wrap gap-1.5 font-mono">
      {choices.map((g) => {
        const active = g.id === goalId
        return (
          <button
            key={g.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? null : g.id)}
            className={
              'max-w-full truncate rounded-full border px-3 py-1.5 text-sm transition-colors ' +
              (active
                ? 'border-zinc-100 bg-zinc-100 text-zinc-900'
                : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-100')
            }
          >
            {g.name}
          </button>
        )
      })}
    </div>,
  )
}
