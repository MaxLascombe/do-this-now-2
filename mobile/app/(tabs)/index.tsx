import { betweenActive } from '@dtn/shared/between'
import { dayIndex } from '@dtn/shared/day-index'
import { newSafeDate } from '@dtn/shared/helpers'
import { withRepeatExceptionsLabel } from '@dtn/shared/repeat-exceptions'
import { findNextActionableSubtask, isSnoozed } from '@dtn/shared/task-sorting'
import {
  snoozeTaskTransition,
  willAdvanceSubtask,
} from '@dtn/shared/task-transitions'
import {
  useAllTasks,
  useCompleteTask,
  useDeleteTask,
  useSelection,
  useSnoozeManyTasks,
  useSnoozeTask,
  useTask,
  useTaskTimer,
  useTopTasks,
  useUnselect,
  useUpdateTask,
} from '@dtn/shared/queries'
import { taskToInput } from '@dtn/shared/task-input'
import { useUndo } from '@dtn/shared/undo'
import { useStuckNudge } from '@dtn/shared/use-stuck'
import {
  formatDueLabel,
  formatRepeat,
  formatSnoozeCount,
} from '@dtn/shared/format'
import { minutesToHours } from '@dtn/shared/time'
import {
  completionConfirmKind,
  confirmMessage,
  currentTimerSeconds,
  isCompletionGated,
} from '@dtn/shared/timer-utils'
import { type Task } from '@dtn/shared/types'
import { Stack, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native'

import { BetweenTimeWidget } from '../../components/BetweenTimeWidget'
import { DueButton } from '../../components/DuePicker'
import { EmptyTasks } from '../../components/EmptyTasks'
import { JumpBackIn } from '../../components/JumpBackIn'
import { ErrorState } from '../../components/ErrorState'
import { RecapCard } from '../../components/RecapCard'
import { Skeleton, TaskRowSkeleton } from '../../components/Skeleton'
import {
  PencilIcon,
  PlayIcon,
  ReturnIcon,
  TrashIcon,
  ZzIcon,
} from '../../components/icons'
import { RowAction, RowMenu, TaskRow } from '../../components/TaskRow'
import { TimerWidget } from '../../components/TimerWidget'
import { useToast } from '../../components/ToastProvider'
import { usePullRefresh } from '../../hooks/usePullRefresh'

export default function Home() {
  const router = useRouter()
  const topTasks = useTopTasks()
  const selection = useSelection()
  const unselectMutation = useUnselect()
  const timer = useTaskTimer()
  const updateTask = useUpdateTask()

  // The authoritative Selected Task turns Home into the single-task Focus
  // View — same as web. Selection is rank-independent, so the task may not be
  // in the top list; fall back to a direct fetch when it isn't.
  const serverSelectedId = selection.data?.selectedTaskId ?? null
  const fetchedSelected = useTask(serverSelectedId ?? '')
  const focusTask = serverSelectedId
    ? ((topTasks.data ?? []).find((t) => t.id === serverSelectedId) ??
      fetchedSelected.data ??
      null)
    : null

  const activeTasks = (topTasks.data ?? []).filter((t) => !isSnoozed(t))
  const topThree = activeTasks.slice(0, 3)
  // Only needed for the empty state's "waiting beyond the horizon" line.
  const allTasks = useAllTasks({ enabled: topThree.length === 0 })
  const waitingBeyondHorizon = Math.max(
    0,
    (allTasks.data ?? []).filter((t) => !isSnoozed(t)).length -
      activeTasks.length,
  )

  const doneMutation = useCompleteTask()
  const deleteMutation = useDeleteTask()
  const snoozeMutation = useSnoozeTask()
  const snoozeManyMutation = useSnoozeManyTasks()
  const toast = useToast()
  const undoStack = useUndo()

  // True when `t` is the one currently held open in the Focus View — so a
  // terminal action on it should also step out of that view.
  const isFocusTask = (t: Task) => !!focusTask && t.id === focusTask.id

  const runComplete = (t: Task, countMeasurement: boolean) => {
    const flowing = isFocusTask(t)
    // Auto-flow (ADR-0005): an explicit Done in the Focus View hands
    // selection straight to the next Top Task, timer running. The server
    // picks it after the completion lands (ADR-0009), so a repeating task
    // that still ranks first is picked again. Row-level Done and the
    // pause-at-target auto-complete never flow. The undo toast rides along
    // either way.
    doneMutation.mutate(
      { id: t.id, countMeasurement, flow: flowing },
      {
        onSuccess: () => {
          toast({
            message: `Done '${t.title}'`,
            actionLabel: 'Undo',
            onAction: () => void undoStack.undoLast(),
          })
        },
      },
    )
  }

  const completeFor = (t: Task) => {
    const now = new Date()
    if (isCompletionGated(t, now)) return
    // Subtask advance keeps the task in the Focus View so the next subtask can
    // be worked — don't exit or fire the count/skip confirm. When every
    // subtask left is snoozed, the task is snoozed away and the step Done
    // flows like a whole-task Snooze (the server and the prediction decide).
    if (willAdvanceSubtask(t, now)) {
      doneMutation.mutate({
        id: t.id,
        countMeasurement: true,
        flow: isFocusTask(t),
      })
      return
    }
    const kind = completionConfirmKind(t, now)
    if (!kind) {
      runComplete(t, true)
      return
    }
    Alert.alert('Count this time?', confirmMessage(t, now, kind), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: "Don't count",
        onPress: () => runComplete(t, false),
      },
      {
        text: 'Count it',
        onPress: () => runComplete(t, true),
      },
    ])
  }

  // A row shows an un-opened task, so its Snooze pushes the whole task out —
  // snoozing just the next subtask makes no sense when it isn't on screen.
  // The Focus View, where the subtask is visible, keeps the subtask-aware one.
  const snoozeFor = (t: Task, wholeTask: boolean) => {
    // Snoozing the whole task out of the active list also leaves the Focus
    // View — mirror the server's pointer-clear so the view exits at once. A
    // lone subtask snooze that keeps the task active stays in the view.
    // While its clock runs, that Snooze flows to the next Top Task like Done
    // (ADR-0009) — the server decides, from the clock it sees.
    let flow = false
    if (isFocusTask(t)) {
      const { nextTask } = snoozeTaskTransition(t, wholeTask, new Date())
      if (isSnoozed(nextTask)) flow = true
    }
    snoozeMutation.mutate(
      { id: t.id, allSubtasks: wholeTask, flow },
      {
        onSuccess: (res) =>
          toast({
            message:
              res.scope === 'subtask' ? 'Subtask snoozed' : 'Task snoozed',
            actionLabel: 'Undo',
            onAction: () => void undoStack.undoLast(),
          }),
      },
    )
  }

  // "Clear my plate from here down" — snooze this task and every task ranked
  // after it. Spans the whole ranked list, not just the three visible rows.
  const snoozeFromHere = (index: number) => {
    const ids = activeTasks.slice(index).map((t) => t.id)
    if (ids.length === 0) return
    snoozeManyMutation.mutate(ids, {
      onSuccess: (res) =>
        toast({
          message: `Snoozed ${res.count} task${res.count === 1 ? '' : 's'}`,
        }),
    })
  }

  const deleteFor = (t: Task) => {
    Alert.alert(
      'Delete task',
      `Are you sure you want to delete '${t.title}'?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            // Deleting the Selected Task exits to the list; its time moves
            // into Between Time (ADR-0009). useDeleteTask clears the
            // pointer and predicts Between Time in one step.
            deleteMutation.mutate(t.id, {
              onSuccess: () =>
                toast({
                  message: `Deleted '${t.title}'`,
                  actionLabel: 'Undo',
                  onAction: () => void undoStack.undoLast(),
                }),
            })
          },
        },
      ],
    )
  }

  // Starting a task's timer selects it server-side, so Home flips to the Focus
  // View and any timer running elsewhere is paused — one task, one timer.
  const startFor = (t: Task) => {
    timer.mutate({ id: t.id, action: { kind: 'start' } })
  }

  // Return: step off the Selected Task (pauses its timer, clears the pointer).
  // A running clock carries on as Between Time (ADR-0009).
  const returnAction = () => unselectMutation.mutate()

  // Between Time: shown above the Top Tasks whenever it's non-zero.
  const between = selection.data?.between
  const showBetween = !focusTask && betweenActive(between)

  const toggleSubtask = (index: number) => {
    if (!focusTask) return
    const subtasks = focusTask.subtasks.map((s, i) =>
      i === index ? { ...s, done: !s.done } : s,
    )
    updateTask.mutate({
      id: focusTask.id,
      input: { ...taskToInput(focusTask), subtasks },
    })
  }

  const offlineFirstLoad =
    topTasks.isPending && topTasks.fetchStatus === 'paused'
  const isBusy =
    (topTasks.isPending && !offlineFirstLoad) || deleteMutation.isPending
  const { refreshing, onRefresh } = usePullRefresh(topTasks.refetch)

  return (
    <View style={{ flex: 1, backgroundColor: '#0a0a0a' }}>
      <Stack.Screen options={{ headerShown: false }} />
      {/* The empty state doesn't scroll, so Jump Back In sits above it. When
          there are tasks it renders inside the ScrollView below instead, so
          it scrolls away with the rest of Home rather than staying pinned. */}
      {!isBusy && !focusTask && topThree.length === 0 && (
        <JumpBackIn onPageIds={[]} />
      )}
      {isBusy ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Loading your tasks"
          style={{ flex: 1, justifyContent: 'center' }}
        >
          <View style={{ paddingHorizontal: 20 }}>
            <Skeleton
              style={{ height: 12, width: 80, marginBottom: 16, marginLeft: 4 }}
            />
          </View>
          <View style={{ gap: 8 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={{ paddingHorizontal: 20 }}>
                <TaskRowSkeleton />
              </View>
            ))}
          </View>
        </View>
      ) : !focusTask && topThree.length === 0 ? (
        <View
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          {showBetween && between && (
            <View style={{ alignSelf: 'stretch' }}>
              <BetweenTimeWidget between={between} />
            </View>
          )}
          {topTasks.isError || offlineFirstLoad ? (
            <ErrorState
              message={
                offlineFirstLoad
                  ? "You're offline. Your tasks load once you reconnect."
                  : "Couldn't load your tasks."
              }
              onRetry={() => topTasks.refetch()}
            />
          ) : (
            <EmptyTasks
              title="Nothing to do right now"
              subtitle={
                waitingBeyondHorizon > 0
                  ? `All caught up — ${waitingBeyondHorizon} task${waitingBeyondHorizon === 1 ? '' : 's'} waiting beyond the horizon.`
                  : "You're all caught up. Add a task to line up what's next."
              }
              onNewTask={() => router.push('/new-task')}
              onViewAll={() => router.push('/tasks')}
            />
          )}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            paddingBottom: 24,
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor="#fafafa"
              colors={['#fafafa']}
            />
          }
        >
          <JumpBackIn onPageIds={focusTask ? [] : topThree.map((t) => t.id)} />
          {focusTask ? (
            <View style={{ marginVertical: 'auto' }}>
              <Hero
                task={focusTask}
                onReturn={returnAction}
                onComplete={() => completeFor(focusTask)}
                onSnooze={() => snoozeFor(focusTask, false)}
                onEdit={() => router.push(`/tasks/${focusTask.id}/edit`)}
                onDelete={() => deleteFor(focusTask)}
                onBreakDown={() =>
                  router.push(`/tasks/${focusTask.id}/edit?focus=subtasks`)
                }
                onToggleSubtask={toggleSubtask}
              />
            </View>
          ) : (
            <View
              style={{
                marginVertical: 'auto',
                paddingHorizontal: 20,
                paddingTop: 16,
              }}
            >
              {showBetween && between && (
                <BetweenTimeWidget between={between} />
              )}
              <RecapCard />
              <Text
                style={{
                  fontFamily: 'JetBrainsMono_400Regular',
                  fontSize: 11,
                  letterSpacing: 2.5,
                  textTransform: 'uppercase',
                  color: '#52525b',
                  marginBottom: 16,
                  paddingHorizontal: 4,
                }}
              >
                what&apos;s next
              </Text>
              <View style={{ gap: 8 }}>
                {topThree.map((t, i) => {
                  const gated = isCompletionGated(t, new Date())
                  return (
                    <TaskRow
                      key={t.id}
                      task={t}
                      centerActions
                      actions={
                        <>
                          <RowAction
                            label="Start"
                            icon={<PlayIcon color="#a1a1aa" size={14} />}
                            onPress={() => startFor(t)}
                          />
                          <RowAction
                            label="Snooze"
                            icon={<ZzIcon size={14} />}
                            onPress={() => snoozeFor(t, true)}
                          />
                          <RowMenu
                            items={[
                              {
                                label: 'Done',
                                onPress: () => completeFor(t),
                                disabled: gated,
                              },
                              {
                                label: 'Snooze this and after',
                                onPress: () => snoozeFromHere(i),
                              },
                              {
                                label: 'Edit',
                                onPress: () =>
                                  router.push(`/tasks/${t.id}/edit`),
                              },
                              {
                                label: 'Delete',
                                onPress: () => deleteFor(t),
                                danger: true,
                              },
                            ]}
                          />
                        </>
                      }
                    />
                  )
                })}
              </View>
            </View>
          )}
        </ScrollView>
      )}
    </View>
  )
}

// The Focus View: the single Selected Task.
function Hero({
  task,
  onReturn,
  onComplete,
  onSnooze,
  onEdit,
  onDelete,
  onToggleSubtask,
  onBreakDown,
}: {
  task: Task
  onReturn: () => void
  onComplete: () => void
  onSnooze: () => void
  onEdit: () => void
  onDelete: () => void
  onToggleSubtask: (index: number) => void
  onBreakDown: () => void
}) {
  const stuck = useStuckNudge(task)
  const nextSub =
    task.subtasks.length > 0
      ? findNextActionableSubtask(task.subtasks, new Date())
      : undefined
  const doneCount = task.subtasks.filter((s) => s.done).length
  const titleText = nextSub?.title ?? task.title
  const dueLabel = formatDueLabel(task.due, task.dueTime)
  // The due chip's Quick Due Picker; the stuck nudge's "Move it" opens it too.
  const [dueOpen, setDueOpen] = useState(false)
  const repeatLabel = withRepeatExceptionsLabel(
    formatRepeat(
      task.repeat,
      task.repeatInterval,
      task.repeatUnit,
      task.repeatWeekdays,
      task.rolling ?? false,
      task.repeatUntil ?? null,
    ),
    task.repeatExceptions,
  )
  const snoozeLabel = formatSnoozeCount(task.snoozeCount)

  // Tick once a second while the timer runs so the Done gate re-evaluates
  // without the user touching the screen. Keyed on the boolean, not the
  // Date object — cache refreshes hand back fresh instances every poll and
  // an identity dep would reset the interval mid-tick (visible stutter).
  const timerRunning = task.timerStartedAt != null
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!timerRunning) return
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [timerRunning])
  const gated = isCompletionGated(task, now)
  const remainingMin = gated
    ? Math.ceil((task.timeFrame * 60 - currentTimerSeconds(task, now)) / 60)
    : 0
  const advance = willAdvanceSubtask(task, now)

  return (
    <View style={{ paddingHorizontal: 20, paddingTop: 16 }}>
      <Text
        style={{
          textAlign: 'center',
          fontFamily: 'JetBrainsMono_400Regular',
          fontSize: 11,
          letterSpacing: 2,
          color: '#71717a',
          textTransform: 'uppercase',
        }}
      >
        Right now
      </Text>
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          textAlign: 'center',
          fontSize: 80,
          lineHeight: 88,
          marginTop: 16,
        }}
      >
        {task.emoji}
      </Text>
      <Text
        style={{
          textAlign: 'center',
          fontFamily: 'Caveat_500Medium',
          fontSize: 52,
          lineHeight: 56,
          maxWidth: 320,
          alignSelf: 'center',
          color: '#fafafa',
          marginTop: 12,
        }}
      >
        {titleText}
      </Text>
      {nextSub && (
        <Text
          style={{
            textAlign: 'center',
            marginTop: 12,
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 13,
            color: '#a1a1aa',
          }}
        >
          part of <Text style={{ color: '#e4e4e7' }}>{task.title}</Text>{' '}
          <Text style={{ color: '#52525b' }}>·</Text>{' '}
          <Text style={{ color: '#fafafa' }}>
            {doneCount}/{task.subtasks.length}
          </Text>
        </Text>
      )}

      <View
        style={{
          marginTop: 16,
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'center',
          gap: 8,
        }}
      >
        {dueLabel && (
          <DueButton
            task={task}
            label={dueLabel}
            overdue={dayIndex(newSafeDate(task.due)) < 0}
            open={dueOpen}
            onOpenChange={setDueOpen}
            textStyle={{ fontSize: 15, color: '#a1a1aa' }}
            style={{
              borderWidth: 1,
              borderColor: '#27272a',
              backgroundColor: 'rgba(24,24,27,0.8)',
              paddingHorizontal: 12,
              paddingVertical: 4,
              borderRadius: 999,
            }}
          >
            <Text
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                fontSize: 15,
                color: '#52525b',
                marginLeft: 6,
              }}
            >
              ▾
            </Text>
          </DueButton>
        )}
        {task.timeFrame ? <Chip>{minutesToHours(task.timeFrame)}</Chip> : null}
        {repeatLabel && <Chip>↻ {repeatLabel}</Chip>}
        {snoozeLabel && <Chip>Zz {task.snoozeCount}</Chip>}
      </View>

      {stuck && (
        <StuckNudgeLine
          label={stuck.label}
          onBreakDown={onBreakDown}
          onMove={() => setDueOpen(true)}
          onDrop={onDelete}
          onDismiss={stuck.dismiss}
        />
      )}

      <Pressable
        onPress={onComplete}
        disabled={gated}
        accessibilityRole="button"
        accessibilityState={{ disabled: gated }}
        style={({ pressed }) => ({
          marginTop: 32,
          width: '100%',
          maxWidth: 320,
          alignSelf: 'center',
          paddingVertical: 14,
          borderRadius: 999,
          opacity: gated ? 0.4 : 1,
          backgroundColor: pressed ? '#e4e4e7' : '#fff',
          alignItems: 'center',
          shadowColor: '#fff',
          shadowOpacity: 0.1,
          shadowRadius: 40,
          shadowOffset: { width: 0, height: 0 },
        })}
      >
        <Text
          style={{
            fontFamily: 'JetBrainsMono_600SemiBold',
            color: '#000',
            fontSize: 18,
          }}
        >
          {gated
            ? `${remainingMin} min to go`
            : advance
              ? 'Subtask Done'
              : 'Done'}
        </Text>
      </Pressable>

      {/* The same five secondary actions web's Focus View shows, in web's
          borderless three-up grid under the Done button. */}
      <View
        style={{
          marginTop: 12,
          width: '100%',
          maxWidth: 320,
          alignSelf: 'center',
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'center',
          columnGap: 8,
          rowGap: 8,
        }}
      >
        <Ghost
          label="Return"
          icon={<ReturnIcon color="#a1a1aa" size={17} />}
          onPress={onReturn}
        />
        <Ghost label="Snooze" icon={<ZzIcon size={17} />} onPress={onSnooze} />
        <Ghost
          label="Edit"
          icon={<PencilIcon color="#a1a1aa" size={17} />}
          onPress={onEdit}
        />
        <Ghost
          label="Delete"
          icon={<TrashIcon size={17} />}
          onPress={onDelete}
        />
      </View>

      <View style={{ marginTop: 24 }}>
        <HeroTimer task={task} />
      </View>

      {task.subtasks.length > 0 && (
        <View style={{ marginTop: 32, gap: 4 }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'baseline',
            }}
          >
            <Text
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                fontSize: 11,
                letterSpacing: 3,
                textTransform: 'uppercase',
                color: '#71717a',
              }}
            >
              Subtasks
            </Text>
            <Text
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                fontSize: 11,
                letterSpacing: 3,
                color: '#71717a',
              }}
            >
              {doneCount}/{task.subtasks.length}
            </Text>
          </View>
          {task.subtasks.map((s, i) => (
            <Pressable
              key={i}
              onPress={() => onToggleSubtask(i)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: s.done }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                borderWidth: 1,
                borderColor: '#27272a',
                borderRadius: 12,
                paddingHorizontal: 16,
                paddingVertical: 10,
                backgroundColor: pressed
                  ? 'rgba(255,255,255,0.04)'
                  : 'rgba(24,24,27,0.6)',
              })}
            >
              <Text style={{ color: s.done ? '#34d399' : '#52525b' }}>
                {s.done ? '☑' : '☐'}
              </Text>
              <Text
                style={{
                  flex: 1,
                  fontFamily: 'JetBrainsMono_400Regular',
                  fontSize: 15,
                  color: s.done ? '#71717a' : '#f4f4f5',
                  textDecorationLine: s.done ? 'line-through' : 'none',
                }}
              >
                {s.title}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  )
}

function HeroTimer({ task }: { task: Task }) {
  const keeperQuery = useTask(task.timekeeperId ?? '')
  const timerTask = task.timekeeperId ? keeperQuery.data : task
  if (!timerTask) return null
  return (
    <TimerWidget
      task={timerTask}
      actionId={task.id}
      plannedMinutes={timerTask.timeFrame}
      compact
    />
  )
}

// Stuck-task nudge (shared/src/stuck.ts): same words and amber accent as
// web's Focus View line, laid out as a small card on the phone.
function StuckNudgeLine({
  label,
  onBreakDown,
  onMove,
  onDrop,
  onDismiss,
}: {
  label: string
  onBreakDown: () => void
  onMove: () => void
  onDrop: () => void
  onDismiss: () => void
}) {
  const action = (text: string, onPress: () => void) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      hitSlop={6}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 999,
        backgroundColor: pressed ? '#27272a' : 'transparent',
      })}
    >
      <Text
        style={{
          fontFamily: 'JetBrainsMono_500Medium',
          fontSize: 14,
          color: '#fafafa',
          textDecorationLine: 'underline',
        }}
      >
        {text}
      </Text>
    </Pressable>
  )
  return (
    <View
      accessibilityRole="summary"
      style={{
        marginTop: 16,
        alignSelf: 'center',
        maxWidth: 360,
        borderWidth: 1,
        borderColor: 'rgba(252,211,77,0.25)',
        backgroundColor: 'rgba(252,211,77,0.05)',
        borderRadius: 16,
        paddingVertical: 8,
        paddingLeft: 14,
        paddingRight: 4,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 14,
            color: '#fde68a',
          }}
        >
          {label}
        </Text>
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          hitSlop={8}
          style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
        >
          <Text style={{ color: '#71717a', fontSize: 15 }}>✕</Text>
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginLeft: -10 }}>
        {action('Break it down', onBreakDown)}
        {action('Move it', onMove)}
        {action('Drop it', onDrop)}
      </View>
    </View>
  )
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: '#27272a',
        backgroundColor: 'rgba(24,24,27,0.8)',
        paddingHorizontal: 12,
        paddingVertical: 4,
        borderRadius: 999,
      }}
    >
      <Text
        style={{
          fontFamily: 'JetBrainsMono_400Regular',
          fontSize: 15,
          color: '#a1a1aa',
        }}
      >
        {children}
      </Text>
    </View>
  )
}

function Ghost({
  label,
  icon,
  onPress,
}: {
  label: string
  icon: React.ReactNode
  onPress: () => void
}) {
  // Icon-only pill (grill 2026-07-20): compact bordered circle; the label
  // survives as the accessibility name.
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        width: 46,
        height: 46,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 999,
        borderWidth: 1,
        borderColor: pressed ? '#52525b' : '#27272a',
        backgroundColor: pressed ? '#18181b' : 'rgba(24,24,27,0.6)',
      })}
    >
      {icon}
    </Pressable>
  )
}
