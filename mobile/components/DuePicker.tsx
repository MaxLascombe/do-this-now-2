import * as Haptics from 'expo-haptics'
import { useState, type ReactNode } from 'react'
import { Modal, Pressable, Text, View, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { startOfToday } from '@dtn/shared/day-index'
import {
  DUE_PICKER_EYEBROW,
  DUE_PICKER_WEEKDAYS,
  dueChips,
  dueSummary,
  monthGrid,
  monthLabel,
  monthOf,
  movedMessage,
  planDueMove,
  sameDay,
  shiftMonth,
  type PickerMonth,
} from '@dtn/shared/due-picker'
import { newSafeDate } from '@dtn/shared/helpers'
import { useUpdateTask } from '@dtn/shared/queries'
import { useUndo } from '@dtn/shared/undo'
import { type Task } from '@dtn/shared/types'

import { useToast } from './ToastProvider'

const OVERDUE = '#fb7185'
const MONO = 'JetBrainsMono_400Regular'
const MONO_SEMI = 'JetBrainsMono_600SemiBold'
const MONO_BOLD = 'JetBrainsMono_700Bold'
// Day tap target on the phone (web desktop uses 36).
const CELL = 44

// The Quick Due Picker on iOS: the web design's bottom sheet (a Platform
// Idiom, ADR-0005) with the same chips, grid and copy from
// @dtn/shared/due-picker. One tap saves and closes; the keyboard hint
// footer is web-only.

// Saves through the normal edit path (undo entry + clock rule), then
// "Moved to Mon Dec 28" with Undo. mutateAsync, because the sheet and often
// the row unmount before the save lands.
function useMoveDue() {
  const update = useUpdateTask()
  const toast = useToast()
  const undo = useUndo()
  return (task: Task, date: Date) => {
    const plan = planDueMove(task, date)
    if (!plan.ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      toast({ message: plan.error })
      return
    }
    void Haptics.selectionAsync()
    update
      .mutateAsync({ id: task.id, input: plan.input })
      .then((saved) =>
        toast({
          message: movedMessage(
            saved.due ? newSafeDate(saved.due) : plan.landsOn,
            startOfToday(),
          ),
          actionLabel: 'Undo',
          onAction: () => void undo.undoLast(),
        }),
      )
      .catch((e: unknown) =>
        toast({
          message:
            e instanceof Error && e.message ? e.message : "Couldn't move it",
        }),
      )
  }
}

// The due label as a button. Its press never reaches the row (a nested
// Pressable claims the touch), so it never focuses or starts the task.
export function DueButton({
  task,
  label,
  overdue,
  style,
  textStyle,
  children,
  open: openProp,
  onOpenChange,
}: {
  task: Task
  label: string
  overdue: boolean
  style?: ViewStyle
  textStyle?: { fontSize?: number; color?: string }
  children?: ReactNode
  // Optional control from outside, e.g. the stuck nudge's "Move it".
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [openState, setOpenState] = useState(false)
  const open = openProp ?? openState
  const setOpen = (value: boolean) => {
    setOpenState(value)
    onOpenChange?.(value)
  }
  const moveDue = useMoveDue()
  const color = overdue ? OVERDUE : (textStyle?.color ?? '#71717a')
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Due ${label}${overdue ? ', overdue' : ''}`}
        accessibilityHint="Change due date"
        style={style}
      >
        {({ pressed }) => (
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text
              style={{
                fontFamily: MONO,
                fontSize: textStyle?.fontSize ?? 13,
                color,
                textDecorationLine: pressed ? 'underline' : 'none',
                textDecorationStyle: 'dashed',
              }}
            >
              {label}
            </Text>
            {children}
          </View>
        )}
      </Pressable>
      <DueSheet
        open={open}
        task={task}
        onClose={() => setOpen(false)}
        onPick={(d) => {
          setOpen(false)
          if (!sameDay(d, newSafeDate(task.due))) moveDue(task, d)
        }}
      />
    </>
  )
}

function DueSheet({
  open,
  task,
  onClose,
  onPick,
}: {
  open: boolean
  task: Task
  onClose: () => void
  onPick: (d: Date) => void
}) {
  const insets = useSafeAreaInsets()
  return (
    <Modal
      visible={open}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close due date picker"
          onPress={onClose}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0,0,0,0.6)',
          }}
        />
        <View
          accessibilityViewIsModal
          accessibilityLabel="Due date"
          style={{
            backgroundColor: '#18181b',
            borderTopWidth: 1,
            borderColor: '#3f3f46',
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            paddingHorizontal: 20,
            paddingTop: 10,
            paddingBottom: insets.bottom + 32,
          }}
        >
          <View
            style={{
              alignSelf: 'center',
              width: 40,
              height: 4,
              borderRadius: 2,
              backgroundColor: '#52525b',
              marginBottom: 14,
            }}
          />
          <Text
            numberOfLines={1}
            style={{
              fontFamily: MONO,
              fontSize: 16,
              color: '#f4f4f5',
              marginBottom: 12,
            }}
          >
            {task.emoji} {task.title}
          </Text>
          {open ? (
            <DuePanel due={newSafeDate(task.due)} onPick={onPick} />
          ) : null}
        </View>
      </View>
    </Modal>
  )
}

function DuePanel({
  due,
  onPick,
}: {
  due: Date
  onPick: (d: Date) => void
}) {
  const today = startOfToday()
  const [month, setMonth] = useState<PickerMonth>(() => monthOf(due))
  const cells = monthGrid(month, { due, today })
  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'baseline',
        }}
      >
        <Text
          style={{
            fontFamily: MONO,
            fontSize: 11,
            letterSpacing: 2.2,
            textTransform: 'uppercase',
            color: '#a1a1aa',
          }}
        >
          {DUE_PICKER_EYEBROW}
        </Text>
        <Text style={{ fontFamily: MONO, fontSize: 12, color: '#a1a1aa' }}>
          {dueSummary(due, today)}
        </Text>
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {dueChips(today, due).map((c) => (
          <Pressable
            key={c.label}
            onPress={() => onPick(c.date)}
            accessibilityRole="button"
            accessibilityState={{ selected: c.active }}
            style={({ pressed }) => ({
              minHeight: 36,
              justifyContent: 'center',
              paddingHorizontal: 12,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: c.active ? '#fafafa' : '#3f3f46',
              backgroundColor: c.active
                ? '#fafafa'
                : pressed
                  ? '#27272a'
                  : 'transparent',
            })}
          >
            <Text
              style={{
                fontFamily: MONO,
                fontSize: 13,
                color: c.active ? '#09090b' : '#a1a1aa',
              }}
            >
              {c.label}
            </Text>
          </Pressable>
        ))}
      </View>

      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <MonthButton
          label="Previous month"
          glyph="‹"
          onPress={() => setMonth(shiftMonth(month, -1))}
        />
        <Text
          accessibilityLiveRegion="polite"
          style={{ fontFamily: MONO_SEMI, fontSize: 14, color: '#fafafa' }}
        >
          {monthLabel(month)}
        </Text>
        <MonthButton
          label="Next month"
          glyph="›"
          onPress={() => setMonth(shiftMonth(month, 1))}
        />
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {DUE_PICKER_WEEKDAYS.map((w) => (
          <View
            key={w}
            style={{ width: `${100 / 7}%`, alignItems: 'center', paddingBottom: 4 }}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text style={{ fontFamily: MONO, fontSize: 11, color: '#71717a' }}>
              {w}
            </Text>
          </View>
        ))}
        {cells.map((c) =>
          c.kind === 'blank' ? (
            <View key={c.key} style={{ width: `${100 / 7}%`, height: CELL }} />
          ) : (
            <View key={c.key} style={{ width: `${100 / 7}%`, padding: 1 }}>
              <Pressable
                onPress={() => onPick(c.date)}
                accessibilityRole="button"
                accessibilityLabel={c.label}
                accessibilityState={{ selected: c.isDue }}
                style={({ pressed }) => ({
                  height: CELL - 2,
                  borderRadius: 8,
                  borderWidth: 1,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderColor: c.isDue
                    ? '#fafafa'
                    : c.isToday
                      ? '#52525b'
                      : 'transparent',
                  backgroundColor: c.isDue
                    ? '#fafafa'
                    : pressed
                      ? '#27272a'
                      : 'transparent',
                })}
              >
                <Text
                  style={{
                    fontFamily: c.isDue
                      ? MONO_BOLD
                      : c.isToday || c.isPast
                        ? MONO
                        : MONO_SEMI,
                    fontSize: 14,
                    fontVariant: ['tabular-nums'],
                    // Past days: dimmer, still 5.2:1 on #18181b.
                    color: c.isDue
                      ? '#09090b'
                      : c.isToday
                        ? '#fafafa'
                        : c.isPast
                          ? '#8b8b94'
                          : '#e4e4e7',
                  }}
                >
                  {c.day}
                </Text>
              </Pressable>
            </View>
          ),
        )}
      </View>
    </View>
  )
}

function MonthButton({
  label,
  glyph,
  onPress,
}: {
  label: string
  glyph: string
  onPress: () => void
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        width: 36,
        height: 36,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: '#3f3f46',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: pressed ? '#27272a' : 'transparent',
      })}
    >
      <Text style={{ fontFamily: MONO, fontSize: 16, color: '#d4d4d8' }}>
        {glyph}
      </Text>
    </Pressable>
  )
}
