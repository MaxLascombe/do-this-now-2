import {
  useJumpBack,
  usePrefetchTask,
  useTaskTimer,
} from '@dtn/shared/queries'
import { useTimeSpentLabel } from '@dtn/shared/use-time-spent'
import { Play } from 'lucide-react'

import useKeyAction from '../hooks/useKeyAction'
import type { TimerFields } from '@dtn/shared/timer-utils'

// Numbering continues past the Top Tasks' 1–3, so the panel reads 4, 5, 6 —
// and those keys resume the task straight away, on Home in either view.
const FIRST_KEY = 4

// Jump Back In (CONTEXT.md): the last three Selected tasks other than the
// current one. One click selects the task and starts its timer — the task
// just left slides onto the top of this list. Home only, both views.
export function JumpBackIn({
  onPageIds = [],
}: {
  // Tasks already visible on Home (the Top Tasks rows); never repeated here.
  onPageIds?: readonly string[]
} = {}) {
  const items = useJumpBack(onPageIds)
  const timer = useTaskTimer()
  const prefetchTask = usePrefetchTask()
  const resume = (id: string) => timer.mutate({ id, action: { kind: 'start' } })

  useKeyAction(
    items.map((t, i) => ({
      key: String(FIRST_KEY + i),
      description: `Jump back in: ${t.title}`,
      action: () => resume(t.id),
    })),
  )

  if (items.length === 0) return null

  return (
    <section
      aria-label="Jump back in"
      className="flex justify-center px-5 pt-3 md:absolute md:top-[72px] md:right-10 md:z-10 md:p-0"
    >
      <div className="w-full max-w-[15rem]">
        <div className="mb-2 px-1 text-center font-mono text-[10px] md:text-left tracking-[0.25em] text-zinc-600 uppercase">
          jump back in
        </div>
        <ul className="flex flex-col gap-1">
          {items.map((t, i) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => resume(t.id)}
                onMouseEnter={() => prefetchTask(t.id)}
                aria-label={`Resume ${t.title}`}
                title={t.title}
                className="group flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 font-mono text-xs text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <span
                  className="hidden w-3 shrink-0 text-center tabular-nums text-zinc-600 md:inline-block"
                  aria-hidden="true"
                >
                  {FIRST_KEY + i}
                </span>
                <span className="text-sm leading-none">{t.emoji}</span>
                <span className="min-w-0 flex-1 truncate text-left text-zinc-200">
                  {t.title}
                </span>
                <TimeSpent task={t} />
                <Play
                  aria-hidden
                  className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-colors group-hover:text-emerald-400"
                />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

// The same coarse "1h05 spent" chip as the task rows, kept small so the
// title keeps the room; absent for an untouched task.
function TimeSpent({ task }: { task: TimerFields }) {
  const label = useTimeSpentLabel(task)
  if (!label) return null
  return (
    <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">
      {label}
    </span>
  )
}
