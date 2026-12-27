import { describe, expect, it } from 'vitest'

import { legacyTagsResponse, withLegacyTags } from '../legacy-tags'

const task = { id: 't', timeFrame: 30, subtasks: [] }

describe('withLegacyTags', () => {
  it('adds empty tags to tasks, however deep, and leaves the rest alone', () => {
    expect(
      withLegacyTags({
        tasks: [task],
        entry: { taskSnapshot: task, actualSeconds: 60 },
        selectedTaskId: null,
        other: { subtasks: [] },
      }),
    ).toEqual({
      tasks: [{ ...task, tags: [] }],
      entry: { taskSnapshot: { ...task, tags: [] }, actualSeconds: 60 },
      selectedTaskId: null,
      other: { subtasks: [] },
    })
  })

  it('keeps tags an old history snapshot already has', () => {
    expect(withLegacyTags({ ...task, tags: ['home'] })).toEqual({
      ...task,
      tags: ['home'],
    })
  })
})

describe('legacyTagsResponse', () => {
  it('rewrites a JSON body and keeps the status', async () => {
    const res = await legacyTagsResponse(
      new Response(JSON.stringify([task]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([{ ...task, tags: [] }])
  })

  it('passes errors and non-JSON responses through', async () => {
    const err = new Response('{"code":"invalid"}', {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
    expect(await legacyTagsResponse(err)).toBe(err)
    const text = new Response('ok')
    expect(await legacyTagsResponse(text)).toBe(text)
  })
})
