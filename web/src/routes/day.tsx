import {
  describeDayWin,
  describeLeftOut,
  formatBlockLength,
  formatBlockTime,
  formatDoneLength,
  formatDoneTime,
  layoutDayPlan,
} from '@dtn/shared/day-plan'
import { formatBedtime } from '@dtn/shared/settings'
import { useDayPlan } from '@dtn/shared/use-day-plan'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'

import { ErrorState } from '../components/ErrorState'
import { KeyHints } from '../components/KeyHints'
import { MobileChrome } from '../components/MobileChrome'
import { PageHeading } from '../components/PageHeading'
import { ACCENT } from '../components/ProgressBar'
import { Skeleton } from '../components/Skeleton'
import { TopBar } from '../components/TopBar'
import { useDate } from '../hooks/useDate'
import useKeyAction from '../hooks/useKeyAction'
import { SHORTCUTS as S, bind } from '../lib/shortcuts'
import type { DayPlan } from '@dtn/shared/day-plan'
import type { KeyAction } from '../hooks/useKeyAction'

export const Route = createFileRoute('/day')({
  head: () => ({ meta: [{ title: 'Your day · Do This Now' }] }),
  component: Day,
})

function Day() {
  const navigate = useNavigate()
  const [sheetOpen, setSheetOpen] = useState(false)
  const { plan, isError, refetch } = useDayPlan(useDate())

  const keyActions: Array<KeyAction> = [
    bind(S.home, () => navigate({ to: '/' })),
    bind(S.now, () => navigate({ to: '/' })),
    bind(S.tasks, () => navigate({ to: '/tasks' })),
    bind(S.newTask, () => navigate({ to: '/new-task' })),
    bind(S.history, () => navigate({ to: '/history' })),
    bind(S.stats, () => navigate({ to: '/stats' })),
  ]
  useKeyAction(keyActions)

  return (
    <div className="flex min-h-screen flex-col">
      <TopBar />
      <MobileChrome
        sheetOpen={sheetOpen}
        onOpenSheet={() => setSheetOpen(true)}
        onCloseSheet={() => setSheetOpen(false)}
      />

      <div className="mx-auto w-full max-w-3xl flex-1 px-5 pt-2 pb-28 md:pb-20">
        <PageHeading eyebrow="top tasks, in order">Your day</PageHeading>
        {plan ? (
          <>
            <p
              className="mt-3 mb-6 font-mono text-sm"
              style={{ color: plan.win.kind === 'short' ? '#a1a1aa' : ACCENT }}
            >
              {describeDayWin(plan.win)}
            </p>
            {plan.blocks.length + plan.done.length === 0 ? (
              <p className="mt-8 text-center font-mono text-sm text-zinc-500">
                Nothing to do right now.
              </p>
            ) : (
              <Calendar plan={plan} />
            )}
          </>
        ) : isError ? (
          <div className="mt-8">
            <ErrorState
              message="Couldn't load your day."
              onRetry={() => void refetch()}
            />
          </div>
        ) : (
          <div
            className="mt-6 flex flex-col gap-1 pl-14"
            role="status"
            aria-label="Loading your day"
          >
            {[60, 96, 44, 72, 120].map((height, i) => (
              <Skeleton
                key={i}
                className="w-full rounded-lg"
                style={{ height }}
              />
            ))}
          </div>
        )}
      </div>

      <div className="fixed right-10 bottom-6 left-10 hidden md:block">
        <KeyHints items={[['Esc', 'home']]} />
      </div>
    </div>
  )
}

const Calendar = ({ plan }: { plan: DayPlan }) => {
  const { height, blocks, done, hours, nowTop, win } = layoutDayPlan(plan)
  const leftOut = describeLeftOut(plan.leftOut)

  // Open on now: a morning's worth of done blocks would push it off screen.
  const nowRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = nowRef.current
    if (el && el.getBoundingClientRect().top > window.innerHeight * 0.6) {
      el.scrollIntoView({ block: 'center' })
    }
  }, [])

  return (
    <>
      <div className="relative font-mono" style={{ height }}>
        {hours.map(({ min, top }) => (
          <div
            key={min}
            aria-hidden="true"
            className="absolute inset-x-0 flex items-center"
            style={{ top, height: 0 }}
          >
            <span className="w-14 shrink-0 text-[11px] text-zinc-500 tabular-nums">
              {/* The now label takes the gutter when the two would overlap. */}
              {nowTop !== null && Math.abs(nowTop - top) < 14
                ? ''
                : formatBedtime(min)}
            </span>
            <span className="h-px flex-1 bg-zinc-800/80" />
          </div>
        ))}

        <ol className="absolute inset-y-0 right-0 left-14">
          {done.map(({ block, top, height: blockHeight }) => (
            <li
              key={block.id}
              className="absolute inset-x-0 flex items-start gap-2 overflow-hidden rounded-lg border border-zinc-800/60 bg-zinc-950 px-3 py-1 text-[13px] leading-5 text-zinc-500"
              style={{ top: top + 1, height: blockHeight - 2 }}
            >
              <span aria-hidden="true">{block.emoji}</span>
              <span className="min-w-0 flex-1 truncate line-through decoration-white/25">
                {block.title}
              </span>
              <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                <span className="hidden sm:inline">
                  {formatDoneTime(block)}
                </span>
                <span className="sm:hidden">{formatDoneLength(block)}</span>
              </span>
              <span aria-hidden="true" style={{ color: ACCENT }}>
                ✓
              </span>
            </li>
          ))}
          {blocks.map(({ block, top, height: blockHeight }) => (
            <li
              key={block.task.id}
              className={
                'absolute inset-x-0 flex items-start gap-2 overflow-hidden rounded-lg border bg-zinc-900 px-3 py-1 text-[13px] leading-5 ' +
                (block.cutOff
                  ? 'border-dashed border-zinc-700 text-zinc-500'
                  : 'border-zinc-800 text-zinc-200')
              }
              style={{ top: top + 1, height: blockHeight - 2 }}
            >
              <span aria-hidden="true">{block.task.emoji}</span>
              <span className="min-w-0 flex-1 truncate">
                {block.task.title}
              </span>
              <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                <span className="hidden sm:inline">
                  {formatBlockTime(block)} ·{' '}
                </span>
                {formatBlockLength(block)}
              </span>
            </li>
          ))}
        </ol>

        {nowTop !== null && (
          <div
            ref={nowRef}
            className="absolute inset-x-0 flex items-center"
            style={{ top: nowTop, height: 0 }}
          >
            <span className="w-14 shrink-0 text-[11px] font-bold text-zinc-50 tabular-nums">
              <span className="sr-only">Now </span>
              {formatBedtime(plan.nowMin)}
            </span>
            <span className="h-px flex-1 bg-zinc-50" />
          </div>
        )}

        {win && (
          <div
            className="absolute inset-x-0 flex items-center gap-2"
            style={{ top: win.top, height: 0, color: ACCENT }}
          >
            <span className="w-12 shrink-0 text-[11px] font-bold tabular-nums">
              {formatBedtime(win.minutesOfDay)}
            </span>
            <span className="h-0.5 flex-1" style={{ background: ACCENT }} />
            <span className="text-xs font-bold">Day won</span>
            <span className="h-0.5 w-4" style={{ background: ACCENT }} />
          </div>
        )}
      </div>
      {leftOut && (
        <p className="mt-6 pl-14 font-mono text-xs text-zinc-500">{leftOut}</p>
      )}
    </>
  )
}
