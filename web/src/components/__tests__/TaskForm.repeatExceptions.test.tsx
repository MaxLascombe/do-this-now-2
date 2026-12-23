// @vitest-environment jsdom
import { ApiProvider } from '@dtn/shared/api-client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TaskForm from '../TaskForm'
import type { ApiClient } from '@dtn/shared/api-client'
import type { TaskInput } from '@dtn/shared/task-input'

// Regression: on the preview, a user picked From/To dates under "Except"
// and pressed Save, but the range never reached the server — the old field
// only put a range in form state after a separate "＋ Add" click. Each row
// is now form state from the moment it exists, so Save always sends it.

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../ConfirmProvider', () => ({
  useConfirm: () => () => Promise.resolve(true),
}))

afterEach(cleanup)

function renderForm(props: Partial<TaskInput> = {}) {
  const submitForm = vi.fn<(input: TaskInput) => void>()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const api = {
    tasks: { list: () => Promise.resolve([]) },
  } as unknown as ApiClient
  render(
    <QueryClientProvider client={qc}>
      <ApiProvider value={api}>
        <TaskForm
          isEdit
          taskId="t1"
          title="test 2"
          emoji="📝"
          due="2026-12-19"
          repeat="Daily"
          timeFrame={30}
          timeframeType="fixed"
          submitForm={submitForm}
          {...props}
        />
      </ApiProvider>
    </QueryClientProvider>,
  )
  return submitForm
}

const saved = (submitForm: ReturnType<typeof renderForm>) => {
  fireEvent.click(screen.getByRole('button', { name: /save/i }))
  expect(submitForm).toHaveBeenCalledTimes(1)
  return submitForm.mock.calls[0][0]
}

describe('TaskForm "Except" ranges reach the save input', () => {
  it('a row added with ＋ and edited is saved without any extra step', () => {
    const submitForm = renderForm()
    fireEvent.click(screen.getByRole('button', { name: 'Add a date range' }))
    fireEvent.change(screen.getByLabelText('Skip from (range 1)'), {
      target: { value: '2026-12-24' },
    })
    fireEvent.change(screen.getByLabelText('Skip until (range 1)'), {
      target: { value: '2027-01-06' },
    })
    expect(saved(submitForm).repeatExceptions).toEqual([
      { start: '2026-12-24', end: '2027-1-6' },
    ])
  })

  it('an end picked before the start clamps to the start', () => {
    const submitForm = renderForm({
      repeatExceptions: [{ start: '2027-3-10', end: '2027-3-12' }],
    })
    fireEvent.change(screen.getByLabelText('Skip until (range 1)'), {
      target: { value: '2027-03-01' },
    })
    expect(saved(submitForm).repeatExceptions).toEqual([
      { start: '2027-3-10', end: '2027-3-10' },
    ])
  })

  it('a second row starts the day after the first ends; rows are sanitized', () => {
    const submitForm = renderForm({
      repeatExceptions: [{ start: '2027-3-10', end: '2027-3-12' }],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add a date range' }))
    expect(screen.getByLabelText('Skip from (range 2)')).toHaveProperty(
      'value',
      '2027-03-13',
    )
    // Move the first row after the second: saved ranges come out in order.
    fireEvent.change(screen.getByLabelText('Skip from (range 1)'), {
      target: { value: '2027-04-01' },
    })
    expect(saved(submitForm).repeatExceptions).toEqual([
      { start: '2027-3-13', end: '2027-3-13' },
      { start: '2027-4-1', end: '2027-4-1' },
    ])
  })

  it('× removes one row and Remove all clears them', () => {
    const submitForm = renderForm({
      repeatExceptions: [
        { start: '2027-3-10', end: '2027-3-12' },
        { start: '2027-5-1', end: '2027-5-1' },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: /^Remove Mar 10/ }))
    expect(screen.queryByLabelText('Skip from (range 2)')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove all' }))
    expect(screen.queryByRole('button', { name: 'Remove all' })).toBeNull()
    expect(saved(submitForm).repeatExceptions).toEqual([])
  })
})
