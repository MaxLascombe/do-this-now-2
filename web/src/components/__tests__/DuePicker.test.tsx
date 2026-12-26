// @vitest-environment jsdom
import { ApiProvider } from '@dtn/shared/api-client'
import { UndoProvider } from '@dtn/shared/undo'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DueButton } from '../DuePicker'
import { ToastProvider } from '../ToastProvider'
import type { ApiClient } from '@dtn/shared/api-client'
import type { Task } from '@dtn/shared/types'

const task = {
  id: 't1',
  userId: 'u',
  title: 'Call the bank',
  emoji: '📞',
  due: '2026-12-23',
  dueTime: '09:30',
  strictDeadline: false,
  canDoEarly: true,
  surface: 'counting',
  repeat: 'No Repeat',
  repeatInterval: 1,
  repeatUnit: 'day',
  repeatWeekdays: [false, false, false, false, false, false, false],
  timeFrame: 8,
  timekeeperId: null,
  timeframeType: 'fluid',
  rolling: false,
  repeatExceptions: [],
  repeatUntil: null,
  timerStartedAt: null,
  timerAccumulatedSeconds: 0,
  measurementCount: 0,
  snooze: null,
  snoozeCount: 0,
  tags: [],
  subtasks: [],
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as Task

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 26, 10, 0))
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function setup(t: Task = task) {
  const update = vi.fn((id: string, input: { due: string }) =>
    Promise.resolve({ ...t, id, ...input }),
  )
  const api = { tasks: { update } } as unknown as ApiClient
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rowClick = vi.fn()
  const pageKey = vi.fn()
  document.addEventListener('keydown', pageKey)
  render(
    <QueryClientProvider client={qc}>
      <ApiProvider value={api}>
        <UndoProvider>
          <ToastProvider>
            <div onClick={rowClick}>
              <DueButton task={t} label="Wed Dec 23" overdue />
            </div>
          </ToastProvider>
        </UndoProvider>
      </ApiProvider>
    </QueryClientProvider>,
  )
  return { update, rowClick, pageKey }
}

const open = () =>
  fireEvent.click(screen.getByRole('button', { name: /change due date/i }))

describe('DueButton', () => {
  it('opens without reaching the row, and shows the design header', () => {
    const { rowClick } = setup()
    open()
    expect(rowClick).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Due date' })).toBeTruthy()
    expect(screen.getByText('Wed, Dec 23 · 3 days ago · 9:30 AM')).toBeTruthy()
    expect(screen.getByText('December 2026')).toBeTruthy()
  })

  it('saves on one tap of a day, keeping dueTime, and toasts with Undo', async () => {
    const { update } = setup()
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Monday, December 28' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toMatchObject({
      due: '2026-12-28',
      dueTime: '09:30',
    })
    expect(await screen.findByText('Moved to Mon Dec 28')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('saves a chip', async () => {
    const { update } = setup()
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toMatchObject({ due: '2026-12-27' })
  })

  it('keeps Esc and arrows from the page; ↵ saves the highlighted day', async () => {
    const { update, pageKey } = setup()
    open()
    act(() => {
      fireEvent.keyDown(document.body, { key: 'ArrowRight' })
      fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    })
    // Highlight moved Dec 23 → 24 → 31.
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(pageKey).not.toHaveBeenCalled()
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toMatchObject({ due: '2026-12-31' })
  })

  it('Esc closes without saving or firing page shortcuts', () => {
    const { update, pageKey } = setup()
    open()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pageKey).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('refuses a move past Repeat until, showing why', () => {
    const { update } = setup({
      ...task,
      repeat: 'Daily',
      repeatUntil: '2026-12-30',
    })
    open()
    fireEvent.click(screen.getByRole('button', { name: '+1 wk' }))
    expect(update).not.toHaveBeenCalled()
    expect(
      screen.getByText('Repeat until must be on or after the due date.'),
    ).toBeTruthy()
  })
})

describe('DueButton opened from outside ("Move it")', () => {
  it('shows the picker when open is set, and reports closing', () => {
    const onOpenChange = vi.fn()
    const api = { tasks: { update: vi.fn() } } as unknown as ApiClient
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <ApiProvider value={api}>
          <UndoProvider>
            <ToastProvider>
              <DueButton
                task={task}
                label="Wed Dec 23"
                overdue
                open
                onOpenChange={onOpenChange}
              />
            </ToastProvider>
          </UndoProvider>
        </ApiProvider>
      </QueryClientProvider>,
    )
    expect(screen.getByRole('dialog', { name: 'Due date' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('Time tab', () => {
  it('sets a time in one tap, keeping the date', async () => {
    const { update } = setup()
    open()
    fireEvent.click(screen.getByRole('tab', { name: 'Time · 9:30 AM' }))
    fireEvent.click(screen.getByRole('button', { name: '5:00 PM' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toMatchObject({
      due: '2026-12-23',
      dueTime: '17:00',
    })
    expect(await screen.findByText('Due Wed Dec 23 at 5:00 PM')).toBeTruthy()
  })

  it('clears the time with No time', async () => {
    const { update } = setup()
    open()
    fireEvent.click(screen.getByRole('tab', { name: 'Time · 9:30 AM' }))
    fireEvent.click(screen.getByRole('button', { name: 'No time' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toMatchObject({ dueTime: null })
    expect(await screen.findByText('Time cleared')).toBeTruthy()
  })

  it('t switches tabs; arrows move slots and ↵ saves', async () => {
    const { update, pageKey } = setup()
    open()
    act(() => {
      fireEvent.keyDown(document.body, { key: 't' })
    })
    expect(
      screen
        .getByRole('tab', { name: 'Time · 9:30 AM' })
        .getAttribute('aria-selected'),
    ).toBe('true')
    act(() => {
      fireEvent.keyDown(document.body, { key: 'ArrowRight' })
      fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    })
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(pageKey).not.toHaveBeenCalled()
    // 9:30 → 10:00 → 11:30 (a row is three slots).
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toMatchObject({ dueTime: '11:30' })
  })
})
