import { describe, expect, it } from 'vitest'

import { newSafeDate } from '../helpers'
import {
  filterJumpBackItems,
  pushRecent,
  resolveJumpBack,
  visibleJumpBack,
} from '../jump-back'
import { isVisibleInTopTasks } from '../task-sorting'
import { makeTask } from './_factories'

// Jump Back In never shows a task the Top Tasks would hide: both run every
// task through isVisibleInTopTasks. These cover each rule from the Jump Back
// In side, plus the "comes back once visible" behaviour (filter on read, the
// stored ids untouched).

const today = newSafeDate('2026-5-1')
const now = new Date(2026, 4, 1, 12, 0)
const HORIZON = 14

const titles = (
  ids: string[],
  rows: ReturnType<typeof makeTask>[],
  at = today,
) => resolveJumpBack(ids, rows, at, HORIZON, now).map((i) => i.title)

describe('isVisibleInTopTasks', () => {
  it('is the Surface gate plus not-snoozed', () => {
    expect(
      isVisibleInTopTasks(makeTask({ due: '2026-5-1' }), today, HORIZON, now),
    ).toBe(true)
    expect(
      isVisibleInTopTasks(
        makeTask({ due: '2026-5-1', snooze: '2026-05-02T00:00:00Z' }),
        today,
        HORIZON,
        now,
      ),
    ).toBe(false)
    expect(
      isVisibleInTopTasks(
        makeTask({ surface: 'due', due: '2026-5-2' }),
        today,
        HORIZON,
        now,
      ),
    ).toBe(false)
    expect(
      isVisibleInTopTasks(
        makeTask({ surface: 'counting', due: '2026-6-1' }),
        today,
        HORIZON,
        now,
      ),
    ).toBe(false)
  })

  it('treats a snooze that has ended as visible', () => {
    const t = makeTask({ due: '2026-5-1', snooze: '2026-04-30T00:00:00Z' })
    expect(isVisibleInTopTasks(t, today, HORIZON, now)).toBe(true)
  })
})

describe('resolveJumpBack — same rules as Top Tasks', () => {
  it('excludes a wait-until-due task before its due date, shows it once due', () => {
    const waits = makeTask({
      id: 'w',
      title: 'Waits',
      surface: 'due',
      due: '2026-5-3',
    })
    const plain = makeTask({ id: 'p', title: 'Plain', due: '2026-5-1' })
    const ids = ['w', 'p']
    expect(titles(ids, [waits, plain])).toEqual(['Plain'])
    // The day before is still hidden; the due date itself shows it.
    expect(titles(ids, [waits, plain], newSafeDate('2026-5-2'))).toEqual([
      'Plain',
    ])
    expect(titles(ids, [waits, plain], newSafeDate('2026-5-3'))).toEqual([
      'Waits',
      'Plain',
    ])
    // Overdue keeps showing.
    expect(titles(ids, [waits, plain], newSafeDate('2026-5-9'))).toEqual([
      'Waits',
      'Plain',
    ])
  })

  it('a due-time never delays a wait-until-due task on its due date', () => {
    const t = makeTask({
      id: 'w',
      title: 'Evening',
      surface: 'due',
      due: '2026-5-1',
      dueTime: '23:00',
    })
    expect(titles(['w'], [t])).toEqual(['Evening'])
  })

  it('the legacy canDoEarly=false encoding also waits for the due date', () => {
    const t = makeTask({
      id: 'l',
      title: 'Legacy',
      canDoEarly: false,
      surface: 'counting',
      due: '2026-5-2',
    })
    expect(titles(['l'], [t])).toEqual([])
    expect(titles(['l'], [t], newSafeDate('2026-5-2'))).toEqual(['Legacy'])
  })

  it('excludes a task that is not yet Counting (due beyond the horizon)', () => {
    const far = makeTask({
      id: 'f',
      title: 'Far',
      surface: 'counting',
      due: '2026-5-16',
    })
    const edge = makeTask({
      id: 'e',
      title: 'Edge',
      surface: 'counting',
      due: '2026-5-15',
    })
    expect(titles(['f', 'e'], [far, edge])).toEqual(['Edge'])
    expect(
      resolveJumpBack(['f'], [far], today, 30, now).map((i) => i.title),
    ).toEqual(['Far'])
  })

  it('excludes a snoozed task, and shows it again once the snooze ends', () => {
    const t = makeTask({
      id: 's',
      title: 'Snoozed',
      due: '2026-5-1',
      snooze: '2026-05-01T18:00:00',
    })
    expect(resolveJumpBack(['s'], [t], today, HORIZON, now)).toEqual([])
    const later = new Date(2026, 4, 1, 19, 0)
    expect(
      resolveJumpBack(['s'], [t], today, HORIZON, later).map((i) => i.title),
    ).toEqual(['Snoozed'])
  })

  it('excludes a task whose subtasks are all done or snoozed', () => {
    const allDone = makeTask({
      id: 'd',
      title: 'All done',
      due: '2026-5-1',
      subtasks: [{ title: 'x', done: true }],
    })
    const allSnoozed = makeTask({
      id: 'z',
      title: 'All snoozed',
      due: '2026-5-1',
      subtasks: [{ title: 'x', done: false, snooze: '2026-05-02T00:00:00' }],
    })
    const open = makeTask({
      id: 'o',
      title: 'Open',
      due: '2026-5-1',
      subtasks: [
        { title: 'x', done: true },
        { title: 'y', done: false },
      ],
    })
    expect(titles(['d', 'z', 'o'], [allDone, allSnoozed, open])).toEqual([
      'Open',
    ])
  })

  it('excludes a repeating task rescheduled past its gate by completion', () => {
    // A Once-due weekly task just completed: next due a week out.
    const t = makeTask({
      id: 'r',
      title: 'Weekly',
      surface: 'due',
      repeat: 'Weekly',
      due: '2026-5-8',
    })
    expect(titles(['r'], [t])).toEqual([])
    expect(titles(['r'], [t], newSafeDate('2026-5-8'))).toEqual(['Weekly'])
  })

  it('skips ids whose row is gone and keeps stored order', () => {
    const a = makeTask({ id: 'a', title: 'A' })
    const c = makeTask({ id: 'c', title: 'C' })
    expect(titles(['c', 'gone', 'a'], [a, c])).toEqual(['C', 'A'])
  })
})

describe('Jump Back In behaviour on the filtered list', () => {
  const rows = [
    makeTask({ id: 'cur', title: 'Current' }),
    makeTask({ id: 'h1', title: 'Hidden 1', surface: 'due', due: '2026-5-9' }),
    makeTask({ id: 'a', title: 'A' }),
    makeTask({ id: 'h2', title: 'Hidden 2', snooze: '2026-05-09T00:00:00' }),
    makeTask({ id: 'b', title: 'B' }),
    makeTask({ id: 'c', title: 'C' }),
    makeTask({ id: 'd', title: 'D' }),
  ]
  const ids = ['cur', 'h1', 'a', 'h2', 'b', 'c', 'd']

  it('backfills past hidden tasks, still max three and minus the current one', () => {
    const items = resolveJumpBack(ids, rows, today, HORIZON, now)
    expect(visibleJumpBack(items, 'cur').map((i) => i.title)).toEqual([
      'A',
      'B',
      'C',
    ])
  })

  it('still drops tasks already on the page', () => {
    const items = resolveJumpBack(ids, rows, today, HORIZON, now)
    expect(visibleJumpBack(items, 'cur', ['a']).map((i) => i.title)).toEqual([
      'B',
      'C',
      'D',
    ])
  })

  it('leaves hidden ids in the stored history so they return when visible', () => {
    // Selecting another task keeps the hidden one in the stored ids…
    const stored = pushRecent(ids, 'b')
    expect(stored).toContain('h1')
    // …and once its due date arrives it is resolved again, in order.
    const items = resolveJumpBack(
      stored,
      rows,
      newSafeDate('2026-5-9'),
      HORIZON,
      now,
    )
    expect(items.map((i) => i.id)).toContain('h1')
  })
})

describe('filterJumpBackItems — the optimistic client list', () => {
  const item = (id: string) => ({ id, emoji: '📝', title: id })
  const waits = makeTask({ id: 'w', surface: 'due', due: '2026-5-3' })
  const plain = makeTask({ id: 'p', due: '2026-5-1' })
  const far = makeTask({ id: 'f', surface: 'counting', due: '2026-6-1' })
  const cache = new Map([waits, plain, far].map((t) => [t.id, t]))
  const lookup = (id: string) => cache.get(id)

  it('drops a just-left wait-until-due task the optimistic push added', () => {
    // Leaving hidden task "w" for "p": the client pushes "p" onto a list that
    // still carries "w" from the optimistic select.
    const items = [item('p'), item('w')]
    const out = filterJumpBackItems(items, lookup, today, HORIZON, now)
    expect(visibleJumpBack(out, 'p')).toEqual([])
    // Once due, the same cached task shows.
    expect(
      filterJumpBackItems(
        items,
        lookup,
        newSafeDate('2026-5-3'),
        HORIZON,
        now,
      ).map((i) => i.id),
    ).toEqual(['p', 'w'])
  })

  it('keeps items whose task is not cached (the server vetted them)', () => {
    expect(
      filterJumpBackItems([item('x')], lookup, today, HORIZON, now),
    ).toEqual([item('x')])
  })

  it('applies no Counting gate while the horizon is unknown', () => {
    const items = [item('f')]
    expect(filterJumpBackItems(items, lookup, today, HORIZON, now)).toEqual([])
    expect(filterJumpBackItems(items, lookup, today, Infinity, now)).toEqual(
      items,
    )
  })

  it('matches resolveJumpBack on the same tasks', () => {
    const ids = ['w', 'p', 'f']
    expect(
      filterJumpBackItems(ids.map(item), lookup, today, HORIZON, now).map(
        (i) => i.id,
      ),
    ).toEqual(
      resolveJumpBack(ids, [...cache.values()], today, HORIZON, now).map(
        (i) => i.id,
      ),
    )
  })
})
