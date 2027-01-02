import {
  GOAL_TIME_DAYS,
  MAX_GOAL_NAME,
  goalPageRows,
  type GoalRow,
} from '@dtn/shared/goals'
import {
  useAllTasks,
  useCreateGoal,
  useGoals,
  useGoalTime,
  useUpdateGoal,
} from '@dtn/shared/queries'
import { minutesToHours } from '@dtn/shared/time'
import { useUndo } from '@dtn/shared/undo'
import * as Haptics from 'expo-haptics'
import { Stack } from 'expo-router'
import { useState } from 'react'
import {
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native'

import { ErrorState } from '../components/ErrorState'
import { PageHeading } from '../components/PageHeading'
import { Skeleton } from '../components/Skeleton'
import { RowMenu } from '../components/TaskRow'
import { useToast } from '../components/ToastProvider'
import { usePullRefresh } from '../hooks/usePullRefresh'

const MONO = 'JetBrainsMono_400Regular'

export default function Goals() {
  const goals = useGoals()
  const time = useGoalTime()
  const { refreshing, onRefresh } = usePullRefresh(() =>
    Promise.all([goals.refetch(), time.refetch()]),
  )

  return (
    <View style={{ flex: 1, backgroundColor: '#0a0a0a' }}>
      <Stack.Screen options={{ title: '' }} />
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 48 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#fafafa"
            colors={['#fafafa']}
          />
        }
      >
        <PageHeading eyebrow={`last ${GOAL_TIME_DAYS} days`}>Goals</PageHeading>
        <View style={{ paddingHorizontal: 20, gap: 12 }}>
          {goals.data ? (
            <GoalList />
          ) : goals.isError ? (
            <ErrorState
              message="Couldn't load your goals."
              onRetry={() => goals.refetch()}
            />
          ) : (
            <View
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Loading goals"
              style={{ gap: 12 }}
            >
              {[0, 1, 2, 3].map((i) => (
                <Skeleton
                  key={i}
                  style={{ height: 96, width: '100%', borderRadius: 16 }}
                />
              ))}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  )
}

function GoalList() {
  const { data: goals = [] } = useGoals()
  const time = useGoalTime()
  const { data: tasks } = useAllTasks()
  const create = useCreateGoal()
  const update = useUpdateGoal()
  const undoStack = useUndo()
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const { rows, archived } = goalPageRows(goals, time.data, tasks)

  const setArchived = (row: GoalRow, value: boolean) => {
    if (!row.goal) return
    void Haptics.selectionAsync()
    update.mutate(
      { id: row.goal.id, archived: value },
      {
        onSuccess: () =>
          toast({
            message: `${value ? 'Archived' : 'Restored'} '${row.name}'`,
            actionLabel: 'Undo',
            onAction: () => void undoStack.undoLast(),
          }),
        onError: (e) => toast({ message: e.message }),
      },
    )
  }

  const card = (row: GoalRow) =>
    row.goal && renaming === row.key ? (
      <NameForm
        key={row.key}
        initial={row.name}
        label={`New name for ${row.name}`}
        submitLabel="Rename"
        onSubmit={(name) =>
          update.mutateAsync({ id: row.key, name }).then(() => undefined)
        }
        onClose={() => setRenaming(null)}
      />
    ) : (
      <GoalCard
        key={row.key}
        row={row}
        timeFailed={time.isError && !time.data}
        onRename={() => setRenaming(row.key)}
        onArchive={(value) => setArchived(row, value)}
      />
    )

  return (
    <>
      {rows.map(card)}

      {adding ? (
        <NameForm
          initial=""
          label="Name of the new goal"
          submitLabel="Add"
          onSubmit={(name) => create.mutateAsync(name).then(() => undefined)}
          onClose={() => setAdding(false)}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          onPress={() => setAdding(true)}
          style={({ pressed }) => ({
            borderRadius: 16,
            borderWidth: 1,
            borderStyle: 'dashed',
            borderColor: '#3f3f46',
            paddingHorizontal: 16,
            paddingVertical: 14,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text style={{ fontFamily: MONO, fontSize: 15, color: '#71717a' }}>
            + Add a goal
          </Text>
        </Pressable>
      )}

      {archived.length > 0 && (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showArchived }}
            onPress={() => setShowArchived((s) => !s)}
            style={{ alignSelf: 'flex-start', paddingVertical: 10 }}
          >
            <Text style={{ fontFamily: MONO, fontSize: 13, color: '#71717a' }}>
              {showArchived ? '▾' : '▸'} {archived.length} archived
            </Text>
          </Pressable>
          {showArchived && archived.map(card)}
        </>
      )}
    </>
  )
}

function GoalCard({
  row,
  timeFailed,
  onRename,
  onArchive,
}: {
  row: GoalRow
  timeFailed: boolean
  onRename: () => void
  onArchive: (archived: boolean) => void
}) {
  const { goal } = row
  const unclassified = row.key === 'unclassified'
  const figures =
    row.minutes === null
      ? timeFailed
        ? "couldn't load time"
        : '…'
      : `${minutesToHours(row.minutes)} · ${Math.round(row.percent)}%`
  return (
    <View
      style={{
        gap: 8,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: '#27272a',
        borderStyle: unclassified ? 'dashed' : 'solid',
        backgroundColor: unclassified ? 'transparent' : 'rgba(24,24,27,0.6)',
        paddingHorizontal: 16,
        paddingVertical: 14,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: 30,
        }}
      >
        <Text
          style={{
            flex: 1,
            fontFamily: MONO,
            fontSize: 15,
            color: goal?.archived ? '#a1a1aa' : '#fafafa',
          }}
        >
          {row.name}
        </Text>
        <Text
          style={{
            fontFamily: MONO,
            fontSize: 13,
            color: '#71717a',
            fontVariant: ['tabular-nums'],
          }}
        >
          {figures}
        </Text>
        {goal && (
          <RowMenu
            items={[
              { label: 'Rename', onPress: onRename },
              goal.archived
                ? { label: 'Restore', onPress: () => onArchive(false) }
                : { label: 'Archive', onPress: () => onArchive(true) },
            ]}
          />
        )}
      </View>
      <View
        style={{
          height: 6,
          borderRadius: 999,
          backgroundColor: '#27272a',
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            height: '100%',
            width: `${row.percent}%`,
            backgroundColor:
              goal && !goal.archived
                ? '#34d399'
                : unclassified
                  ? '#52525b'
                  : '#71717a',
          }}
        />
      </View>
      <Text style={{ fontFamily: MONO, fontSize: 13, color: '#71717a' }}>
        {row.detail}
      </Text>
    </View>
  )
}

function NameForm({
  initial,
  label,
  submitLabel,
  onSubmit,
  onClose,
}: {
  initial: string
  label: string
  submitLabel: string
  onSubmit: (name: string) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const trimmed = name.trim()
  const disabled = !trimmed || saving

  const submit = async () => {
    if (disabled) return
    if (trimmed === initial) return onClose()
    setSaving(true)
    setError(null)
    try {
      await onSubmit(trimmed)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.")
      setSaving(false)
    }
  }

  return (
    <View
      style={{
        gap: 8,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: '#52525b',
        backgroundColor: 'rgba(24,24,27,0.6)',
        paddingHorizontal: 16,
        paddingVertical: 12,
      }}
    >
      <TextInput
        autoFocus
        accessibilityLabel={label}
        placeholder="What you want your time to go toward"
        placeholderTextColor="#52525b"
        value={name}
        maxLength={MAX_GOAL_NAME}
        onChangeText={setName}
        returnKeyType="done"
        submitBehavior="submit"
        onSubmitEditing={() => void submit()}
        style={{
          fontFamily: MONO,
          fontSize: 15,
          color: '#fafafa',
          paddingVertical: 6,
        }}
      />
      {error && (
        <Text
          accessibilityRole="alert"
          style={{ fontFamily: MONO, fontSize: 13, color: '#fb7185' }}
        >
          {error}
        </Text>
      )}
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'flex-end',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <Pressable accessibilityRole="button" onPress={onClose} hitSlop={8}>
          <Text style={{ fontFamily: MONO, fontSize: 13, color: '#71717a' }}>
            Cancel
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => void submit()}
          style={{
            borderRadius: 999,
            backgroundColor: '#f4f4f5',
            paddingHorizontal: 14,
            paddingVertical: 7,
            opacity: disabled ? 0.4 : 1,
          }}
        >
          <Text style={{ fontFamily: MONO, fontSize: 13, color: '#18181b' }}>
            {submitLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  )
}
