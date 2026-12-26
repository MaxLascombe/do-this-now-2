import { startOfToday } from '@dtn/shared/day-index'
import {
  DUE_PICKER_EYEBROW,
  DUE_PICKER_KEY_HINT,
  DUE_PICKER_TIME_KEY_HINT,
  DUE_PICKER_WEEKDAYS,
  dueChips,
  dueSummary,
  formatClock,
  monthGrid,
  monthLabel,
  monthOf,
  moveHighlight,
  moveKeyFor,
  moveSlot,
  sameDay,
  shiftMonth,
  timeSlots,
  timeTabLabel,
} from '@dtn/shared/due-picker'
import { newSafeDate } from '@dtn/shared/helpers'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMoveDue } from '../hooks/useMoveDue'
import type { DueTab, PickerMonth } from '@dtn/shared/due-picker'
import type { Task } from '@dtn/shared/types'
import type { CSSProperties, MouseEvent, ReactNode } from 'react'

const OVERDUE = '#fb7185'
const WIDTH = 330
// Phone-width web gets the bottom sheet (a Platform Idiom, ADR-0005).
const PHONE_QUERY = '(max-width: 767px)'

const usePhoneWidth = () => {
  const [phone, setPhone] = useState(
    () =>
      typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches,
  )
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY)
    const on = () => setPhone(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return phone
}

// The month grid, chips and header — the same content in the desktop
// popover and the phone sheet. One tap on a chip or a day calls `onPick`.
export function DuePickerPanel({
  due,
  dueTime,
  today,
  onPick,
  onPickTime,
  tab,
  onTab,
  highlight,
  slotHighlight,
  month,
  onMonth,
  cell,
  keyHint,
}: {
  due: Date
  dueTime: string | null
  today: Date
  onPick: (d: Date) => void
  onPickTime: (t: string | null) => void
  tab: DueTab
  onTab: (t: DueTab) => void
  // The keyboard cursors (desktop), drawn as a ring; null when untouched.
  highlight: Date | null
  slotHighlight: string | null
  month: PickerMonth
  onMonth: (m: PickerMonth) => void
  // Day / slot tap target: 36px desktop, 44px phone.
  cell: number
  keyHint: boolean
}) {
  const cells = monthGrid(month, { due, today })
  const tabClass = (on: boolean) =>
    'h-[30px] flex-1 rounded-lg text-xs transition-colors ' +
    (on
      ? 'bg-zinc-700 font-semibold text-zinc-50'
      : 'text-zinc-400 hover:text-zinc-100')
  return (
    <div className="flex flex-col gap-3 text-left font-mono">
      <div className="flex items-baseline justify-between">
        <span className="text-[10px] tracking-[0.2em] text-zinc-400 uppercase">
          {DUE_PICKER_EYEBROW}
        </span>
        <span className="text-[11px] text-zinc-400">
          {dueSummary(due, today, dueTime)}
        </span>
      </div>
      <div
        role="tablist"
        aria-label="Due date or time"
        className="flex gap-1 rounded-[10px] border border-zinc-800 bg-zinc-950 p-[3px]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'date'}
          onClick={() => onTab('date')}
          className={tabClass(tab === 'date')}
          style={{ minHeight: cell === 44 ? 36 : undefined }}
        >
          Date
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'time'}
          onClick={() => onTab('time')}
          className={tabClass(tab === 'time')}
          style={{ minHeight: cell === 44 ? 36 : undefined }}
        >
          {timeTabLabel(dueTime)}
        </button>
      </div>
      {tab === 'time' ? (
        <TimeSlots
          dueTime={dueTime}
          onPickTime={onPickTime}
          slotHighlight={slotHighlight}
          cell={cell}
        />
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {dueChips(today, due).map((c) => (
              <button
                key={c.label}
                type="button"
                onClick={() => onPick(c.date)}
                aria-pressed={c.active}
                className={
                  'rounded-full border px-2.5 py-1 text-xs transition-colors ' +
                  (c.active
                    ? 'border-zinc-50 bg-zinc-50 text-zinc-950'
                    : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-100')
                }
                style={{ minHeight: cell === 44 ? 36 : undefined }}
              >
                {c.label}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <MonthButton
              label="Previous month"
              onClick={() => onMonth(shiftMonth(month, -1))}
            >
              ‹
            </MonthButton>
            <span
              className="text-[13px] font-semibold text-zinc-50"
              aria-live="polite"
            >
              {monthLabel(month)}
            </span>
            <MonthButton
              label="Next month"
              onClick={() => onMonth(shiftMonth(month, 1))}
            >
              ›
            </MonthButton>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center" role="grid">
            {DUE_PICKER_WEEKDAYS.map((w) => (
              <span
                key={w}
                className="pb-1 text-[10px] text-zinc-500"
                aria-hidden="true"
              >
                {w}
              </span>
            ))}
            {cells.map((c) =>
              c.kind === 'blank' ? (
                <span key={c.key} style={{ height: cell }} />
              ) : (
                <button
                  key={c.key}
                  type="button"
                  aria-label={c.label}
                  aria-current={c.isDue ? 'date' : undefined}
                  onClick={() => onPick(c.date)}
                  className={
                    'rounded-lg border text-[13px] tabular-nums transition-colors ' +
                    (c.isDue
                      ? 'border-zinc-50 bg-zinc-50 font-bold text-zinc-950'
                      : c.isToday
                        ? 'border-zinc-600 text-zinc-50 hover:bg-zinc-800'
                        : c.isPast
                          ? 'border-transparent hover:bg-zinc-800'
                          : 'border-transparent font-semibold text-zinc-200 hover:bg-zinc-800') +
                    (highlight && sameDay(highlight, c.date)
                      ? ' ring-2 ring-zinc-300 ring-offset-1 ring-offset-zinc-900'
                      : '')
                  }
                  // Past days are dimmer but still 5.2:1 on zinc-900.
                  style={{
                    height: cell,
                    color:
                      !c.isDue && !c.isToday && c.isPast
                        ? '#8b8b94'
                        : undefined,
                  }}
                >
                  {c.day}
                </button>
              ),
            )}
          </div>
        </>
      )}
      {keyHint && (
        <div className="border-t border-zinc-800 pt-2.5 text-[10px] text-zinc-500">
          {tab === 'time' ? DUE_PICKER_TIME_KEY_HINT : DUE_PICKER_KEY_HINT}
        </div>
      )}
    </div>
  )
}

// The Time tab: No time, then half-hour slots in a scrolling grid that
// opens scrolled to the current time.
function TimeSlots({
  dueTime,
  onPickTime,
  slotHighlight,
  cell,
}: {
  dueTime: string | null
  onPickTime: (t: string | null) => void
  slotHighlight: string | null
  cell: number
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const target = slotHighlight ?? dueTime
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-slot="${target ?? ''}"]`,
    )
    // scrollIntoView is missing in jsdom.
    if (el && typeof el.scrollIntoView === 'function')
      el.scrollIntoView({ block: 'nearest' })
  }, [target])
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => onPickTime(null)}
        aria-pressed={dueTime === null}
        className={
          'self-start rounded-full border px-2.5 py-1 text-xs transition-colors ' +
          (dueTime === null
            ? 'border-zinc-50 bg-zinc-50 text-zinc-950'
            : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-100')
        }
        style={{ minHeight: cell === 44 ? 36 : undefined }}
      >
        No time
      </button>
      <div
        ref={listRef}
        className="grid grid-cols-3 content-start gap-0.5 overflow-y-auto"
        style={{ height: cell * 7 }}
      >
        {timeSlots(dueTime).map((t) => (
          <button
            key={t}
            type="button"
            data-slot={t}
            aria-pressed={t === dueTime}
            onClick={() => onPickTime(t)}
            className={
              'rounded-lg border text-xs tabular-nums transition-colors ' +
              (t === dueTime
                ? 'border-zinc-50 bg-zinc-50 font-bold text-zinc-950'
                : 'border-transparent text-zinc-300 hover:bg-zinc-800') +
              (t === slotHighlight ? ' ring-2 ring-zinc-300 ring-inset' : '')
            }
            style={{ minHeight: cell === 44 ? 44 : 34 }}
          >
            {formatClock(t)}
          </button>
        ))}
      </div>
    </div>
  )
}

const MonthButton = ({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    onClick={onClick}
    className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-700 text-zinc-300 transition-colors hover:border-zinc-500 hover:text-zinc-50"
  >
    {children}
  </button>
)

// Wherever a task's due date shows, it's this button: a click opens the
// Quick Due Picker (popover on desktop, bottom sheet at phone width) and one
// tap saves. It stops the click from reaching its row, so it never focuses,
// selects or starts the task.
export function DueButton({
  task,
  label,
  overdue,
  align = 'start',
  className = '',
  children,
  open: openProp,
  onOpenChange,
}: {
  task: Task
  label: string
  overdue: boolean
  // Rows anchor the popover at the label's left; the Focus View centers it.
  align?: 'start' | 'center'
  className?: string
  children?: ReactNode
  // Optional control from outside, e.g. the stuck nudge's "Move it" opens
  // the same picker anchored to the Focus View chip.
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [openState, setOpenState] = useState(false)
  const open = openProp ?? openState
  const setOpen = (next: boolean | ((o: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(open) : next
    setOpenState(value)
    onOpenChange?.(value)
  }
  const triggerRef = useRef<HTMLButtonElement>(null)

  const toggle = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    setOpen((o) => !o)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        onMouseDown={(e) => e.stopPropagation()}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Due ${label}${overdue ? ' (overdue)' : ''}. Change due date`}
        title={overdue ? 'Overdue — change due date' : 'Change due date'}
        className={
          'group cursor-pointer focus-visible:outline-none ' + className
        }
        style={overdue ? { color: OVERDUE } : undefined}
      >
        <span className="border-b border-dashed border-transparent group-hover:border-current group-focus-visible:border-current">
          {label}
        </span>
        {children}
      </button>
      {open && (
        <DuePickerOverlay
          task={task}
          anchor={triggerRef}
          align={align}
          onClose={(refocus) => {
            setOpen(false)
            if (refocus) triggerRef.current?.focus()
          }}
        />
      )}
    </>
  )
}

function DuePickerOverlay({
  task,
  anchor,
  align,
  onClose,
}: {
  task: Task
  anchor: React.RefObject<HTMLButtonElement | null>
  align: 'start' | 'center'
  onClose: (refocus: boolean) => void
}) {
  const phone = usePhoneWidth()
  const { moveDate, setTime } = useMoveDue()
  const today = startOfToday()
  const due = newSafeDate(task.due)
  const dueTime = task.dueTime ?? null
  const [tab, setTab] = useState<DueTab>('date')
  const [month, setMonth] = useState<PickerMonth>(() => monthOf(due))
  const [highlight, setHighlight] = useState<Date | null>(null)
  const [slotHighlight, setSlotHighlight] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<CSSProperties | null>(null)

  const pick = (d: Date) => {
    onClose(true)
    if (sameDay(d, due)) return
    moveDate(task, d)
  }
  const pickTime = (t: string | null) => {
    onClose(true)
    if (t === dueTime) return
    setTime(task, t)
  }

  // Keep the newest handlers for the window listener without re-binding.
  const stateRef = useRef({
    tab,
    highlight,
    slotHighlight,
    due,
    dueTime,
    pick,
    pickTime,
    onClose,
  })
  stateRef.current = {
    tab,
    highlight,
    slotHighlight,
    due,
    dueTime,
    pick,
    pickTime,
    onClose,
  }

  // The picker owns the keyboard while open: Esc closes, arrows move, ↵
  // saves — captured on window ahead of every page shortcut (all of which
  // listen on document), so none of them fire underneath.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return
      e.stopPropagation()
      const s = stateRef.current
      if (e.key === 'Escape') {
        e.preventDefault()
        s.onClose(true)
        return
      }
      if (e.key === 't') {
        e.preventDefault()
        const next = s.tab === 'date' ? 'time' : 'date'
        stateRef.current = { ...s, tab: next }
        setTab(next)
        return
      }
      const move = moveKeyFor(e.key)
      // Two quick presses can land before a re-render: keep the ref current.
      if (move && s.tab === 'time') {
        e.preventDefault()
        const slots = timeSlots(s.dueTime)
        const from = slots.indexOf(s.slotHighlight ?? s.dueTime ?? '12:00')
        const next = slots[moveSlot(Math.max(0, from), move, slots.length)]
        stateRef.current = { ...s, slotHighlight: next }
        setSlotHighlight(next)
        return
      }
      if (move) {
        e.preventDefault()
        const next = moveHighlight(s.highlight ?? s.due, move)
        stateRef.current = { ...s, highlight: next }
        setHighlight(next)
        setMonth(monthOf(next))
        return
      }
      if (e.key === 'Enter') {
        // A focused chip / day / slot / month button activates itself.
        const el = document.activeElement
        if (el instanceof HTMLButtonElement && panelRef.current?.contains(el))
          return
        e.preventDefault()
        if (s.tab === 'time') s.pickTime(s.slotHighlight ?? s.dueTime)
        else s.pick(s.highlight ?? s.due)
      }
    }
    const onDown = (e: Event) => {
      const t = e.target as Node
      if (panelRef.current?.contains(t) || anchor.current?.contains(t)) return
      stateRef.current.onClose(false)
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('mousedown', onDown)
    }
  }, [anchor])

  // Desktop: anchor under the label (flipped above when the viewport is
  // short), clamped inside the window.
  useLayoutEffect(() => {
    if (phone) return
    const place = () => {
      const r = anchor.current?.getBoundingClientRect()
      const h = panelRef.current?.offsetHeight ?? 0
      if (!r) return
      const vw = window.innerWidth
      const vh = window.innerHeight
      const rawLeft =
        align === 'center' ? r.left + r.width / 2 - WIDTH / 2 : r.left - 12
      const left = Math.max(8, Math.min(rawLeft, vw - WIDTH - 8))
      const below = r.bottom + 8
      const top =
        below + h > vh - 8 && r.top - 8 - h > 8 ? r.top - 8 - h : below
      setPos({ position: 'fixed', top, left, width: WIDTH })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [phone, align, anchor])

  // Focus moves into the picker so screen readers land in it.
  useEffect(() => {
    panelRef.current?.focus()
  }, [phone])

  const panel = (
    <DuePickerPanel
      due={due}
      dueTime={dueTime}
      today={today}
      onPick={pick}
      onPickTime={pickTime}
      tab={tab}
      onTab={setTab}
      highlight={highlight}
      slotHighlight={slotHighlight}
      month={month}
      onMonth={setMonth}
      cell={phone ? 44 : 36}
      keyHint={!phone}
    />
  )

  if (phone) {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-end">
        <button
          type="button"
          aria-label="Close due date picker"
          onClick={() => onClose(true)}
          className="absolute inset-0 bg-black/60"
        />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Due date"
          tabIndex={-1}
          className="relative w-full rounded-t-3xl border-t border-zinc-700 bg-zinc-900 px-5 pt-2.5 font-mono outline-none"
          style={{
            paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 2rem)',
          }}
        >
          <div className="mx-auto mb-3.5 h-1 w-10 rounded-full bg-zinc-600" />
          <div className="mb-3 truncate text-[15px] text-zinc-100">
            <span aria-hidden="true">{task.emoji} </span>
            {task.title}
          </div>
          {panel}
        </div>
      </div>,
      document.body,
    )
  }

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Due date"
      tabIndex={-1}
      className="z-50 rounded-2xl border border-zinc-700 bg-zinc-900 p-3.5 font-mono shadow-2xl shadow-black/60 outline-none"
      style={
        pos ?? { position: 'fixed', top: -9999, left: -9999, width: WIDTH }
      }
    >
      {panel}
    </div>,
    document.body,
  )
}
