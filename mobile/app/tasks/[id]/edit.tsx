import { newSafeDate } from '@dtn/shared/helpers'
import { useDeleteTask, useUpdateTask } from '@dtn/shared/queries'
import { useUndo } from '@dtn/shared/undo'
import { useTaskEditSession } from '@dtn/shared/use-task-edit'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Alert, Text, View } from 'react-native'

import { ErrorState } from '../../../components/ErrorState'
import { Skeleton } from '../../../components/Skeleton'
import { TaskForm } from '../../../components/TaskForm'
import { useToast } from '../../../components/ToastProvider'

export default function EditTask() {
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>()
  const router = useRouter()
  // Refetches on open; the form refills with fresh data until the user
  // changes something, and a save merges over the latest server copy.
  const edit = useTaskEditSession(id ?? '')
  const taskQuery = edit.query
  const mutation = useUpdateTask()
  const deleteMutation = useDeleteTask()
  const undoStack = useUndo()
  const toast = useToast()

  if (taskQuery.isPending || !taskQuery.data || !edit.seed) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#0a0a0a',
        }}
      >
        <Stack.Screen options={{ title: 'Edit' }} />
        {taskQuery.isPending ? (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Loading task"
            style={{ width: '100%', paddingHorizontal: 20, gap: 24 }}
          >
            <Skeleton style={{ height: 16, width: '33%' }} />
            <Skeleton style={{ height: 80, width: '100%', borderRadius: 16 }} />
            <Skeleton
              style={{ height: 288, width: '100%', borderRadius: 16 }}
            />
          </View>
        ) : taskQuery.isError ? (
          <ErrorState
            message="Couldn't load this task."
            onRetry={() => taskQuery.refetch()}
          />
        ) : (
          <ErrorState message="Task not found." />
        )}
      </View>
    )
  }

  const task = taskQuery.data
  const seed = edit.seed
  const dueDate = newSafeDate(seed.due)

  const onDelete = () => {
    Alert.alert('Delete task', `Delete '${task.title}'?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteMutation.mutate(task.id, {
            onSuccess: () => {
              router.back()
              toast({
                message: `Deleted '${task.title}'`,
                actionLabel: 'Undo',
                onAction: () => void undoStack.undoLast(),
              })
            },
          })
        },
      },
    ])
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#0a0a0a' }}>
      <Stack.Screen
        options={{
          title: `Edit: ${task.title}`,
          headerRight: edit.isRefreshing
            ? () => (
                <Text
                  accessibilityRole="progressbar"
                  accessibilityLabel="Syncing task"
                  style={{
                    fontFamily: 'JetBrainsMono_400Regular',
                    fontSize: 11,
                    letterSpacing: 3,
                    color: '#71717a',
                    textTransform: 'uppercase',
                  }}
                >
                  syncing
                </Text>
              )
            : undefined,
        }}
      />
      <TaskForm
        key={edit.formKey}
        initial={{
          title: seed.title,
          emoji: seed.emoji,
          dueMonth: dueDate.getMonth() + 1,
          dueDay: dueDate.getDate(),
          dueYear: dueDate.getFullYear(),
          dueTime: seed.dueTime,
          strictDeadline: seed.strictDeadline,
          canDoEarly: seed.canDoEarly,
          surface: seed.surface,
          repeat: seed.repeat,
          repeatInterval: seed.repeatInterval,
          repeatUnit: seed.repeatUnit,
          repeatWeekdays: seed.repeatWeekdays,
          timeFrame: seed.timeFrame,
          timekeeperId: seed.timekeeperId,
          timeframeType: seed.timeframeType,
          rolling: seed.rolling ?? false,
          repeatExceptions: seed.repeatExceptions ?? [],
          repeatUntil: seed.repeatUntil ?? null,
          goalId: seed.goalId,
          upkeep: seed.upkeep,
          subtasks: seed.subtasks,
        }}
        taskId={id}
        initialFocus={
          focus === 'subtasks' || focus === 'due' ? focus : undefined
        }
        isSaving={mutation.isPending}
        errorMessage={mutation.error?.message ?? null}
        onDelete={onDelete}
        onDirtyChange={edit.setDirty}
        onSubmit={(input) =>
          mutation.mutate(
            { id: id ?? '', input: edit.resolveSubmit(input) },
            { onSuccess: () => router.back() },
          )
        }
      />
    </View>
  )
}
