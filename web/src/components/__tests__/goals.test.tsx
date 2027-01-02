// @vitest-environment jsdom
import { ApiProvider } from '@dtn/shared/api-client'
import { UndoProvider } from '@dtn/shared/undo'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Goals } from '../../routes/goals'
import TaskForm from '../TaskForm'
import { ToastProvider } from '../ToastProvider'
import type { ReactNode } from 'react'
import type { ApiClient } from '@dtn/shared/api-client'
import type { Goal, GoalUpdate } from '@dtn/shared/goals'
import type { TaskInput } from '@dtn/shared/task-input'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  createFileRoute: () => () => ({}),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))
vi.mock('../ConfirmProvider', () => ({
  useConfirm: () => () => Promise.resolve(true),
}))
vi.mock('../TopBar', () => ({ TopBar: () => null }))
vi.mock('../MobileChrome', () => ({ MobileChrome: () => null }))

afterEach(cleanup)

const goal = (id: string, over: Partial<Goal> = {}): Goal => ({
  id,
  name: `Goal ${id}`,
  archived: false,
  ...over,
})

function setup(ui: ReactNode, goals: Array<Goal>) {
  let stored = goals
  const api = {
    tasks: { list: () => Promise.resolve([]) },
    goals: {
      list: () => Promise.resolve(stored),
      time: () =>
        Promise.resolve([{ goal: 'A', trackedMinutes: 90, sharePercent: 60 }]),
      create: (name: string) => {
        if (stored.some((g) => g.name === name))
          return Promise.reject(new Error('Name taken'))
        const made = goal('new', { name })
        stored = [...stored, made]
        return Promise.resolve(made)
      },
      update: (id: string, patch: GoalUpdate) => {
        stored = stored.map((g) => (g.id === id ? { ...g, ...patch } : g))
        return Promise.resolve(stored.find((g) => g.id === id))
      },
    },
  } as unknown as ApiClient
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ApiProvider value={api}>
        <UndoProvider>
          <ToastProvider>{ui}</ToastProvider>
        </UndoProvider>
      </ApiProvider>
    </QueryClientProvider>,
  )
  return () => stored
}

const button = (name: string) => screen.getByRole('button', { name })

describe('the goal picker in the task form', () => {
  const open = (props: Partial<TaskInput>) => {
    const submitForm = vi.fn<(input: TaskInput) => void>()
    setup(
      <TaskForm
        isEdit
        taskId="t1"
        title="Sample"
        emoji="📝"
        due="2026-12-19"
        repeat="Daily"
        timeFrame={30}
        timeframeType="fixed"
        submitForm={submitForm}
        {...props}
      />,
      [goal('A'), goal('B', { archived: true })],
    )
    return () => {
      fireEvent.click(screen.getByRole('button', { name: /save/i }))
      return submitForm.mock.calls[0][0]
    }
  }

  it('saves one link, the last one picked', async () => {
    const save = open({ goalId: null, upkeep: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Goal A' }))
    fireEvent.click(button('Upkeep'))
    expect(screen.queryByRole('button', { name: 'Goal B' })).toBeNull()
    expect(save()).toMatchObject({ goalId: null, upkeep: true })
  })

  it('a second tap leaves the task not classified', async () => {
    const save = open({ goalId: 'A', upkeep: false })
    const chip = await screen.findByRole('button', { name: 'Goal A' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(chip)
    screen.getByText('not classified')
    expect(save()).toMatchObject({ goalId: null, upkeep: false })
  })

  it('sends no link for a task cached before goals existed', () => {
    const saved = open({})()
    expect(saved.goalId).toBeUndefined()
    expect(saved.upkeep).toBeUndefined()
  })
})

describe('the Goals page', () => {
  it('shows time per goal', async () => {
    setup(<Goals />, [goal('A')])
    const card = await screen.findByTestId('goal-A')
    await within(card).findByText('1h30 · 60%')
  })

  it('adds a goal, and says why a taken name is refused', async () => {
    const stored = setup(<Goals />, [goal('A')])
    fireEvent.click(await screen.findByRole('button', { name: '+ Add a goal' }))
    const input = screen.getByLabelText('Name of the new goal')
    fireEvent.change(input, { target: { value: 'Goal A' } })
    fireEvent.click(button('Add'))
    await screen.findByText('Name taken')
    fireEvent.change(input, { target: { value: ' Goal C ' } })
    fireEvent.click(button('Add'))
    await screen.findByTestId('goal-new')
    expect(stored().map((g) => g.name)).toEqual(['Goal A', 'Goal C'])
  })

  it('renames a goal', async () => {
    const stored = setup(<Goals />, [goal('A')])
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    fireEvent.change(screen.getByLabelText('New name for Goal A'), {
      target: { value: 'Goal Z' },
    })
    fireEvent.click(button('Rename'))
    await screen.findByText('Goal Z')
    expect(stored()).toEqual([goal('A', { name: 'Goal Z' })])
  })

  it('archives with an undo', async () => {
    const stored = setup(<Goals />, [goal('A')])
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(stored()[0].archived).toBe(false))
    await screen.findByTestId('goal-A')
  })
})
