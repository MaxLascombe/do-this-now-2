import { dateString } from '@dtn/shared/helpers'
import {
  formatExceptionRange,
  sanitizeRepeatExceptions,
} from '@dtn/shared/repeat-exceptions'
import { useState } from 'react'
import type { RepeatException } from '@dtn/shared/repeat-exceptions'

// The TaskForm's "Except" section (CONTEXT.md): date ranges during which a
// repeating task skips its occurrences. Lists the ranges with remove
// buttons and offers a from/to pair of the form's native date inputs to
// add one; a single day is a range whose start equals its end.

const toIso = (key: string): string => {
  const [y, m, d] = key.split('-').map((s) => parseInt(s))
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${y}-${pad(m)}-${pad(d)}`
}
const fromIso = (iso: string): string => {
  const [y, m, d] = iso.split('-').map((x) => parseInt(x))
  return `${y}-${m}-${d}`
}
const ord = (key: string) => {
  const [y, m, d] = key.split('-').map((x) => parseInt(x))
  return y * 10000 + m * 100 + d
}

const inputClass =
  'min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-sm text-zinc-100 outline-none tabular-nums [color-scheme:dark] focus:border-zinc-600'

export default function RepeatExceptionsField({
  value,
  onChange,
}: {
  value: Array<RepeatException>
  onChange: (next: Array<RepeatException>) => void
}) {
  const today = dateString(new Date())
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState(today)

  const add = () => {
    onChange(sanitizeRepeatExceptions([...value, { start, end }]))
  }

  return (
    <div className="font-mono">
      {value.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {value.map((r) => (
            <span
              key={`${r.start}|${r.end}`}
              className="flex items-center gap-1.5 rounded-full border border-zinc-700 py-1 pr-1.5 pl-3 text-xs text-zinc-200"
            >
              {formatExceptionRange(r)}
              <button
                type="button"
                aria-label={`Remove ${formatExceptionRange(r)}`}
                onClick={() => onChange(value.filter((x) => x !== r))}
                className="flex h-5 w-5 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="date"
          aria-label="Skip from"
          value={toIso(start)}
          onChange={(e) => {
            if (!e.target.value) return
            const next = fromIso(e.target.value)
            setStart(next)
            if (ord(end) < ord(next)) setEnd(next)
          }}
          className={inputClass}
        />
        <span className="text-xs text-zinc-500">to</span>
        <input
          type="date"
          aria-label="Skip until"
          value={toIso(end)}
          min={toIso(start)}
          onChange={(e) => {
            if (!e.target.value) return
            const next = fromIso(e.target.value)
            setEnd(ord(next) < ord(start) ? start : next)
          }}
          className={inputClass}
        />
        <button
          type="button"
          onClick={add}
          className="flex h-8 items-center justify-center rounded-full border border-zinc-800 px-3 text-xs text-zinc-300 hover:border-zinc-600"
        >
          ＋ Add
        </button>
      </div>
      <div className="mt-1.5 text-xs text-zinc-500">
        occurrences inside these dates are skipped — they never count as
        missed
      </div>
    </div>
  )
}
