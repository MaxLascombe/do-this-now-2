import {
  formatExceptionRange,
  nextExceptionRow,
  setExceptionRowEnd,
  setExceptionRowStart,
} from '@dtn/shared/repeat-exceptions'
import type { RepeatException } from '@dtn/shared/repeat-exceptions'

// The TaskForm's "Except" section (CONTEXT.md): date ranges during which a
// repeating task skips its occurrences. Each range is an editable From/To
// row of the form's native date inputs, and is in form state as soon as it
// exists — "＋" adds a row, × removes one, "Remove all" clears them. A
// single day is a row whose start equals its end. Rows keep the order the
// user made them in; TaskForm sanitizes (orders, dedupes) on submit.

const toIso = (key: string): string => {
  const [y, m, d] = key.split('-').map((s) => parseInt(s))
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${y}-${pad(m)}-${pad(d)}`
}
const fromIso = (iso: string): string => {
  const [y, m, d] = iso.split('-').map((x) => parseInt(x))
  return `${y}-${m}-${d}`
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
  const setRow = (i: number, row: RepeatException) =>
    onChange(value.map((r, j) => (j === i ? row : r)))

  return (
    <div className="font-mono">
      {value.length > 0 && (
        <div className="mb-2 flex flex-col gap-2">
          {value.map((r, i) => {
            const label = formatExceptionRange(r)
            return (
              <div key={i} className="flex items-center gap-2">
                <input
                  type="date"
                  aria-label={`Skip from (range ${i + 1})`}
                  value={toIso(r.start)}
                  onChange={(e) => {
                    if (!e.target.value) return
                    setRow(i, setExceptionRowStart(r, fromIso(e.target.value)))
                  }}
                  className={inputClass}
                />
                <span className="text-xs text-zinc-500">to</span>
                <input
                  type="date"
                  aria-label={`Skip until (range ${i + 1})`}
                  value={toIso(r.end)}
                  min={toIso(r.start)}
                  onChange={(e) => {
                    if (!e.target.value) return
                    setRow(i, setExceptionRowEnd(r, fromIso(e.target.value)))
                  }}
                  className={inputClass}
                />
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  onClick={() => onChange(value.filter((_, j) => j !== i))}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Add a date range"
          onClick={() => onChange([...value, nextExceptionRow(value)])}
          className="flex h-8 w-8 items-center justify-center rounded-full border border-zinc-800 text-sm text-zinc-300 hover:border-zinc-600"
        >
          ＋
        </button>
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="flex h-8 items-center justify-center rounded-full px-3 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
          >
            Remove all
          </button>
        )}
      </div>
      <div className="mt-1.5 text-xs text-zinc-500">
        occurrences inside these dates are skipped — they never count as
        missed
      </div>
    </div>
  )
}
