import {
  BETWEEN_GUARD_SECONDS,
  BETWEEN_LABEL,
  
  betweenSeconds
} from '@dtn/shared/between'
import { useBetweenTimer } from '@dtn/shared/queries'
import { formatTimerSeconds } from '@dtn/shared/timer-utils'
import { Pause, Play, SlidersVertical } from 'lucide-react'
import { useEffect, useState } from 'react'

import { TimerAdjustModal } from './TimerAdjustModal'
import type {BetweenState} from '@dtn/shared/between';

const ACCENT = '#34d399'
const STREAK = '#f59e0b'

// Between Time (ADR-0009): the clock while nothing is Selected, shown above
// the Top Tasks. Looks and acts like the Focus View's compact TimerWidget —
// pause/resume, the adjust modal with Clear — and carries its own guard: past
// 5 minutes, ask whether to clear it. The next Start adds it all to that task.
export function BetweenTimeWidget({ between }: { between: BetweenState }) {
  const timer = useBetweenTimer()
  const running = !!between.startedAt

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [running])
  const seconds = betweenSeconds(between, now)

  const [adjustOpen, setAdjustOpen] = useState(false)
  const add = (sec: number) => timer.mutate({ kind: 'add', seconds: sec })
  const clear = () => timer.mutate({ kind: 'reset' })

  // The guard latches "Keep it" until Between Time drops back under the
  // threshold (cleared, or taken by a Select), like the Runaway Guard.
  const tripped = seconds >= BETWEEN_GUARD_SECONDS
  const [kept, setKept] = useState(false)
  useEffect(() => {
    if (!tripped) setKept(false)
  }, [tripped])

  return (
    <div className="mb-6">
      <div
        className="mx-auto flex w-fit items-center gap-6 rounded-2xl border border-zinc-800 bg-zinc-900/40 px-5 py-3 font-mono"
        style={running ? { borderColor: ACCENT } : undefined}
      >
        <div className="flex flex-col gap-1">
          <span className="text-[10px] tracking-[0.25em] text-zinc-500 uppercase">
            {BETWEEN_LABEL}
          </span>
          <div className="flex items-center gap-3">
            {running && (
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  background: ACCENT,
                  animation: 'pulse 1.4s ease-in-out infinite',
                }}
              />
            )}
            <span
              className="tabular-nums"
              style={{
                fontSize: '1.875rem',
                fontWeight: 700,
                color: running ? ACCENT : '#fafafa',
                lineHeight: 1,
              }}
            >
              {formatTimerSeconds(seconds)}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAdjustOpen(true)}
            aria-label="Adjust Between Time"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-zinc-800 text-sm text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100"
          >
            <SlidersVertical size={16} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => timer.mutate({ kind: running ? 'pause' : 'start' })}
            aria-label={running ? 'Pause Between Time' : 'Resume Between Time'}
            className={
              'flex h-11 w-11 items-center justify-center rounded-full text-lg transition-colors ' +
              (running
                ? 'bg-amber-400/90 text-zinc-900 hover:bg-amber-400'
                : 'bg-zinc-50 text-zinc-900 hover:bg-zinc-100')
            }
          >
            {running ? (
              <Pause size={18} fill="currentColor" aria-hidden />
            ) : (
              <Play size={18} fill="currentColor" aria-hidden />
            )}
          </button>
        </div>
      </div>
      <p className="mt-2 px-1 text-center font-mono text-[11px] text-zinc-600">
        Goes to the next task you start.
      </p>

      {tripped && !kept && (
        <div
          role="alert"
          className="mt-3 rounded-xl border px-3 py-2.5 font-mono text-xs"
          style={{
            borderColor: 'rgba(245,158,11,0.4)',
            background: 'rgba(245,158,11,0.08)',
            color: STREAK,
          }}
        >
          <div>
            Between tasks for {formatTimerSeconds(seconds)} — still deciding?
            Clear it or pick a task.
          </div>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={clear}
              className="rounded-full border border-amber-500/40 px-3 py-1 hover:bg-amber-500/10"
            >
              Clear it
            </button>
            <button
              type="button"
              onClick={() => setAdjustOpen(true)}
              className="rounded-full border border-amber-500/40 px-3 py-1 hover:bg-amber-500/10"
            >
              Custom…
            </button>
            <button
              type="button"
              onClick={() => setKept(true)}
              className="rounded-full border border-zinc-700 px-3 py-1 text-zinc-400 hover:bg-zinc-800"
            >
              Keep it
            </button>
          </div>
        </div>
      )}

      <TimerAdjustModal
        open={adjustOpen}
        seconds={seconds}
        disabled={false}
        onAdd={(m) => add(m * 60)}
        onClear={() => {
          clear()
          setAdjustOpen(false)
        }}
        onClose={() => setAdjustOpen(false)}
      />
    </div>
  )
}
