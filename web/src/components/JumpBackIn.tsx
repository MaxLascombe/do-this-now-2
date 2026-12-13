import {
  useJumpBack,
  usePrefetchTask,
  useTaskTimer,
} from '@dtn/shared/queries'
import { Play } from 'lucide-react'

// Jump Back In (CONTEXT.md): the last three Selected tasks other than the
// current one. One click selects the task and starts its timer — the task
// just left slides onto the top of this list. Home only, both views.
export function JumpBackIn() {
  const items = useJumpBack()
  const timer = useTaskTimer()
  const prefetchTask = usePrefetchTask()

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
          {items.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() =>
                  timer.mutate({ id: t.id, action: { kind: 'start' } })
                }
                onMouseEnter={() => prefetchTask(t.id)}
                aria-label={`Resume ${t.title}`}
                title={t.title}
                className="group flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 font-mono text-xs text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <span className="text-sm leading-none">{t.emoji}</span>
                <span className="min-w-0 flex-1 truncate text-left text-zinc-200">
                  {t.title}
                </span>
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
