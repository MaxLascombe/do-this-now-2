import { describe, expect, it } from 'vitest'

import {
  JUMP_BACK_DEPTH,
  dropRecent,
  pushRecent,
  pushRecentItem,
  staysInJumpBackOnComplete,
  visibleJumpBack,
} from '../jump-back'

const item = (id: string) => ({ id, emoji: '🧪', title: `Task ${id}` })

describe('pushRecent', () => {
  it('moves a re-selected task to the head without duplicating it', () => {
    expect(pushRecent(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b'])
  })

  it('keeps more than the three shown, capped at the depth', () => {
    const ids = Array.from({ length: JUMP_BACK_DEPTH }, (_, i) => `t${i}`)
    const next = pushRecent(ids, 'new')
    expect(next).toHaveLength(JUMP_BACK_DEPTH)
    expect(next[0]).toBe('new')
    expect(next).not.toContain(`t${JUMP_BACK_DEPTH - 1}`)
  })
})

describe('dropRecent', () => {
  it('removes only the given task', () => {
    expect(dropRecent(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
  })
})

describe('visibleJumpBack', () => {
  it('hides the current Selected Task and shows the next three', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map(item)
    expect(visibleJumpBack(items, 'a').map((i) => i.id)).toEqual([
      'b',
      'c',
      'd',
    ])
  })

  it('backfills from deeper in the list when nothing is selected', () => {
    const items = ['b', 'c', 'd', 'e'].map(item)
    expect(visibleJumpBack(items, null).map((i) => i.id)).toEqual([
      'b',
      'c',
      'd',
    ])
  })

  it('skips tasks already on the page and backfills from the stack', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map(item)
    expect(
      visibleJumpBack(items, null, ['a', 'c']).map((i) => i.id),
    ).toEqual(['b', 'd', 'e'])
  })

  it('tolerates a cache without the field', () => {
    expect(visibleJumpBack(undefined, 'a')).toEqual([])
  })
})

describe('pushRecentItem (optimistic select)', () => {
  it('switching to a recent task puts the task just left first in the panel', () => {
    // A is selected (head); user clicks C in the panel.
    const items = ['a', 'b', 'c', 'd'].map(item)
    const next = pushRecentItem(items, 'c')
    expect(next.map((i) => i.id)).toEqual(['c', 'a', 'b', 'd'])
    expect(visibleJumpBack(next, 'c').map((i) => i.id)).toEqual([
      'a',
      'b',
      'd',
    ])
  })

  it('inserts a task not yet in the list when its details are known', () => {
    expect(pushRecentItem([item('a')], 'z', item('z')).map((i) => i.id)).toEqual(
      ['z', 'a'],
    )
  })
})

describe('staysInJumpBackOnComplete', () => {
  it('keeps a fixed repeating task — completion closes a chunk of ongoing work', () => {
    expect(
      staysInJumpBackOnComplete({ timeframeType: 'fixed', repeat: 'Daily' }),
    ).toBe(true)
  })

  it('drops fluid repeating and one-off tasks', () => {
    expect(
      staysInJumpBackOnComplete({ timeframeType: 'fluid', repeat: 'Daily' }),
    ).toBe(false)
    expect(
      staysInJumpBackOnComplete({
        timeframeType: 'fixed',
        repeat: 'No Repeat',
      }),
    ).toBe(false)
  })
})
