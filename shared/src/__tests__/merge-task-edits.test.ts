import { describe, expect, it } from 'vitest'

import { mergeTaskEdits, sameTaskInput, taskToInput } from '../task-input'
import type { TaskInput } from '../task-input'
import { makeTask } from './_factories'

const base = taskToInput(
  makeTask({
    title: 'Write report',
    due: '2026-5-1',
    timeFrame: 30,
    timeframeType: 'fluid',
    subtasks: [
      { title: 'outline', done: false },
      { title: 'draft', done: false },
    ],
    tags: ['work'],
  }),
)
const edit = (over: Partial<TaskInput>): TaskInput => ({ ...base, ...over })

describe('mergeTaskEdits', () => {
  it('returns the server copy when the user changed nothing', () => {
    const latest = edit({ title: 'Write the report', tags: ['work', 'q4'] })
    expect(mergeTaskEdits(base, base, latest)).toEqual(latest)
  })

  it("keeps the user's edits when the server didn't move", () => {
    const edited = edit({ title: 'Mine' })
    expect(mergeTaskEdits(base, edited, base)).toEqual(edited)
  })

  it("keeps the user's field and takes the server's other fields", () => {
    const edited = edit({ title: 'Mine' })
    const latest = edit({ dueTime: '09:30', strictDeadline: true })
    expect(mergeTaskEdits(base, edited, latest)).toEqual({
      ...latest,
      title: 'Mine',
    })
  })

  it('the user wins a field both sides changed', () => {
    const merged = mergeTaskEdits(
      base,
      edit({ title: 'Mine' }),
      edit({ title: 'Theirs' }),
    )
    expect(merged.title).toBe('Mine')
  })

  it('treats an unpadded and a padded due date as the same day', () => {
    const latest = edit({ due: '2026-06-01' })
    const merged = mergeTaskEdits(base, edit({ due: '2026-05-01' }), latest)
    expect(merged.due).toBe('2026-06-01')
  })

  it('moves the time frame and its keeper as one group', () => {
    const keeper = '00000000-0000-4000-8000-000000000001'
    // The user moved the task under a keeper; the server changed the
    // time frame. Mixing the two would break the XOR rule.
    const edited = edit({ timeFrame: 0, timekeeperId: keeper })
    const latest = edit({ timeFrame: 45 })
    const merged = mergeTaskEdits(base, edited, latest)
    expect(merged.timeFrame).toBe(0)
    expect(merged.timekeeperId).toBe(keeper)
  })

  it('moves the repeat rule as one group', () => {
    const edited = edit({ repeat: 'Custom', repeatInterval: 2, repeatUnit: 'week' })
    const latest = edit({ repeat: 'Daily' })
    const merged = mergeTaskEdits(base, edited, latest)
    expect(merged).toMatchObject({
      repeat: 'Custom',
      repeatInterval: 2,
      repeatUnit: 'week',
    })
  })

  it('compares the waits-until-due pair by meaning, not encoding', () => {
    // Stored 'anytime' projects to 'counting'; the form re-emits it the
    // same way. A server flip to 'due' must win.
    const latest = edit({ canDoEarly: false, surface: 'due' })
    const merged = mergeTaskEdits(
      base,
      edit({ canDoEarly: true, surface: 'counting', title: 'Mine' }),
      latest,
    )
    expect(merged.canDoEarly).toBe(false)
    expect(merged.surface).toBe('due')
  })

  it('treats a null subtask snooze like an absent one', () => {
    const withNull = edit({
      subtasks: base.subtasks.map((s) => ({ ...s, snooze: null as never })),
    })
    const latest = edit({ title: 'Theirs' })
    expect(mergeTaskEdits(withNull, base, latest).title).toBe('Theirs')
  })

  describe('subtasks', () => {
    it("takes the server's ticks when the user left subtasks alone", () => {
      const latest = edit({
        subtasks: [
          { title: 'outline', done: true },
          { title: 'draft', done: false },
        ],
      })
      const merged = mergeTaskEdits(base, edit({ title: 'Mine' }), latest)
      expect(merged.subtasks).toEqual(latest.subtasks)
    })

    it("keeps the user's addition and the server's tick together", () => {
      const edited = edit({
        subtasks: [...base.subtasks, { title: 'send', done: false }],
      })
      const latest = edit({
        subtasks: [
          { title: 'outline', done: true },
          { title: 'draft', done: false },
          { title: 'proofread', done: false },
        ],
      })
      expect(mergeTaskEdits(base, edited, latest).subtasks).toEqual([
        { title: 'outline', done: true },
        { title: 'draft', done: false },
        { title: 'send', done: false },
        { title: 'proofread', done: false },
      ])
    })

    it("drops an item the server removed unless the user changed it", () => {
      const edited = edit({
        subtasks: [
          { title: 'outline', done: false },
          { title: 'draft', done: true },
          { title: 'send', done: false },
        ],
      })
      const latest = edit({ subtasks: [] })
      expect(mergeTaskEdits(base, edited, latest).subtasks).toEqual([
        { title: 'draft', done: true },
        { title: 'send', done: false },
      ])
    })

    it("the user's tick wins over the server's on the same item", () => {
      const edited = edit({
        subtasks: [
          { title: 'outline', done: true },
          { title: 'draft', done: false },
          { title: 'new', done: false },
        ],
      })
      const latest = edit({
        subtasks: [
          { title: 'outline', done: false, snooze: '2026-5-3' },
          { title: 'draft', done: true },
        ],
      })
      expect(mergeTaskEdits(base, edited, latest).subtasks).toEqual([
        { title: 'outline', done: true },
        { title: 'draft', done: true },
        { title: 'new', done: false },
      ])
    })
  })

  describe('tags', () => {
    it("takes the server's tags when the user left them alone", () => {
      const latest = edit({ tags: ['work', 'urgent'] })
      expect(mergeTaskEdits(base, base, latest).tags).toEqual(['work', 'urgent'])
    })

    it("applies the server's additions and removals to the user's set", () => {
      const edited = edit({ tags: ['work', 'mine'] })
      const latest = edit({ tags: ['Theirs'] })
      expect(mergeTaskEdits(base, edited, latest).tags).toEqual([
        'mine',
        'Theirs',
      ])
    })

    it('does not duplicate a tag both sides added', () => {
      const edited = edit({ tags: ['work', 'q4'] })
      const latest = edit({ tags: ['work', 'Q4'] })
      expect(mergeTaskEdits(base, edited, latest).tags).toEqual(['work', 'q4'])
    })
  })
})

describe('sameTaskInput', () => {
  it('ignores timer and bookkeeping fields', () => {
    const a = makeTask()
    const b = makeTask({
      timerStartedAt: new Date(),
      timerAccumulatedSeconds: 120,
      updatedAt: new Date(),
    })
    expect(sameTaskInput(a, b)).toBe(true)
  })

  it('sees a change to any form field', () => {
    expect(sameTaskInput(makeTask(), makeTask({ title: 'other' }))).toBe(false)
    expect(
      sameTaskInput(
        makeTask(),
        makeTask({ subtasks: [{ title: 'x', done: false }] }),
      ),
    ).toBe(false)
    expect(sameTaskInput(makeTask(), makeTask({ tags: ['x'] }))).toBe(false)
  })
})
