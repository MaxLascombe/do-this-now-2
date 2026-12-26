import { useApi } from '@dtn/shared/api-client'
import { formatDueDistance } from '@dtn/shared/format'
import { dateString, newSafeDate, newSafeDateTime } from '@dtn/shared/helpers'
import { useAllTasks } from '@dtn/shared/queries'
import { sanitizeRepeatExceptions } from '@dtn/shared/repeat-exceptions'
import {
  type RepeatOption,
  type RepeatUnit,
  type RepeatWeekdays,
  type SubTask,
  type TaskInput,
  type TimeframeType,
  NEW_TASK_DEFAULTS,
  defaultStrictDeadline,
  initialWaitsForDue,
  taskInputSchema,
} from '@dtn/shared/task-input'
import { useReportDirty } from '@dtn/shared/use-task-edit'
import DateTimePicker from '@react-native-community/datetimepicker'
import { format } from 'date-fns'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  KeyboardAvoidingView,
  ScrollView,
  Switch as RNSwitch,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { RepeatExceptionsField } from './RepeatExceptionsField'

const ACCENT = '#34d399'
const OVERDUE = '#fb7185'

const dayShort = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const

const repeatOptions: RepeatOption[] = [
  'No Repeat',
  'Daily',
  'Weekdays',
  'Weekly',
  'Monthly',
  'Yearly',
  'Custom',
]
const repeatUnits: RepeatUnit[] = ['day', 'week', 'month', 'year']

type Props = {
  initial?: Partial<{
    title: string
    emoji: string
    dueMonth: number
    dueDay: number
    dueYear: number
    dueTime: string | null
    strictDeadline: boolean
    canDoEarly: boolean
    surface?: 'anytime' | 'counting' | 'due'
    repeat: RepeatOption
    repeatInterval: number
    repeatUnit: RepeatUnit
    repeatWeekdays: RepeatWeekdays
    timeFrame: number
    timekeeperId: string | null
    timeframeType: TimeframeType
    rolling: boolean
    repeatExceptions: Array<{ start: string; end: string }>
    repeatUntil: string | null
    subtasks: SubTask[]
    tags: string[]
  }>
  // Required in edit mode so we can exclude this task from its own
  // keeper-candidate list.
  taskId?: string
  isSaving?: boolean
  errorMessage?: string | null
  onSubmit: (input: TaskInput) => void
  onDelete?: () => void
  // Edit mode: told whether the user has changed anything since the form
  // mounted, so the screen knows if fresh server data may refill it.
  onDirtyChange?: (dirty: boolean) => void
  // Opened from the Stuck-task nudge: 'subtasks' lands on a fresh step to
  // type (Break it down), 'due' opens the due-date sheet (Move it).
  initialFocus?: 'subtasks' | 'due'
}

export function TaskForm({
  initial = {},
  taskId,
  isSaving = false,
  errorMessage,
  onSubmit,
  onDelete,
  onDirtyChange,
  initialFocus,
}: Props) {
  const api = useApi()
  const [title, setTitle] = useState(initial.title ?? '')
  const [emoji, setEmoji] = useState(initial.emoji ?? '')
  const [emojiOptions, setEmojiOptions] = useState<string[]>(
    initial.emoji ? [initial.emoji] : [],
  )
  const [emojiLoading, setEmojiLoading] = useState(false)
  const [dueDate, setDueDate] = useState(
    initial.dueYear && initial.dueMonth && initial.dueDay
      ? new Date(initial.dueYear, initial.dueMonth - 1, initial.dueDay)
      : newSafeDate(dateString(new Date())),
  )
  const [dueTime, setDueTime] = useState<string | null>(initial.dueTime ?? null)
  // A new task's strict switch follows its repeat rule (on for one-offs,
  // off for repeats) until the user flips it; an edit keeps what's stored.
  const [chosenStrictDeadline, setChosenStrictDeadline] = useState<
    boolean | undefined
  >(initial.strictDeadline)
  const [waitsForDue, setWaitsForDue] = useState(
    initialWaitsForDue(initial.surface, initial.canDoEarly),
  )
  const [repeat, setRepeat] = useState<RepeatOption>(
    initial.repeat ?? 'No Repeat',
  )
  const strictDeadline = chosenStrictDeadline ?? defaultStrictDeadline(repeat)
  const [repeatInterval, setRepeatInterval] = useState(
    initial.repeatInterval ?? 1,
  )
  const [repeatUnit, setRepeatUnit] = useState<RepeatUnit>(
    initial.repeatUnit ?? 'day',
  )
  const [repeatWeekdays, setRepeatWeekdays] = useState<RepeatWeekdays>(
    initial.repeatWeekdays ?? [false, false, false, false, false, false, false],
  )
  const [timeFrame, setTimeFrame] = useState(
    initial.timeFrame ?? NEW_TASK_DEFAULTS.timeFrame,
  )
  const [timekeeperId, setTimekeeperId] = useState<string | null>(
    initial.timekeeperId ?? null,
  )
  const [timeframeType, setTimeframeType] = useState<TimeframeType>(
    initial.timeframeType ?? 'fluid',
  )
  const [rolling, setRolling] = useState(initial.rolling ?? false)
  const [repeatExceptions, setRepeatExceptions] = useState(
    initial.repeatExceptions ?? [...NEW_TASK_DEFAULTS.repeatExceptions],
  )
  // Repeat until (CONTEXT.md): off by default; "No Repeat" clears it.
  const [repeatUntil, setRepeatUntil] = useState<string | null>(
    initial.repeatUntil ?? NEW_TASK_DEFAULTS.repeatUntil,
  )
  const chooseRepeat = (r: RepeatOption) => {
    setRepeat(r)
    if (r === 'No Repeat') setRepeatUntil(null)
  }
  const nextSubtaskKey = useRef(0)
  const newKey = () => `s${++nextSubtaskKey.current}`
  const [subtasks, setSubtasks] = useState<Array<SubTask & { _key: string }>>(
    () => {
      const seeded = (initial.subtasks ?? []).map((s) => ({
        ...s,
        _key: newKey(),
      }))
      // Break it down: start with an empty step to type into, as part of the
      // form's starting state (so it isn't "dirty").
      if (initialFocus === 'subtasks') {
        seeded.push({ done: false, title: '', _key: newKey() })
      }
      return seeded
    },
  )
  // Index of the step Break it down should focus, once.
  const autoFocusIndex = initialFocus === 'subtasks' ? subtasks.length - 1 : -1
  const [hasSubtasks, setHasSubtasks] = useState(subtasks.length > 0)
  const [tags, setTags] = useState<Array<string>>(initial.tags ?? [])
  const [tagDraft, setTagDraft] = useState('')
  const addTagFrom = (raw: string) => {
    const t = raw.trim()
    if (t && !tags.some((x) => x.toLowerCase() === t.toLowerCase()))
      setTags([...tags, t])
    setTagDraft('')
  }
  const addTag = () => addTagFrom(tagDraft)
  const [keeperQuery, setKeeperQuery] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})

  const [openSheet, setOpenSheet] = useState<
    null | 'date' | 'dueTime' | 'repeat' | 'repeatUntil' | 'keeper'
  >(initialFocus === 'due' ? 'date' : null)

  // Eligible timekeepers: this user's fixed-type tasks with a positive
  // time frame, excluding the current task.
  const allTasksQuery = useAllTasks({ enabled: timeFrame === 0 })
  const keeperCandidates = (allTasksQuery.data ?? [])
    .filter(
      (t) =>
        t.timeframeType === 'fixed' &&
        t.timeFrame > 0 &&
        (!taskId || t.id !== taskId),
    )
    .sort((a, b) => a.title.localeCompare(b.title))
  const selectedKeeper = keeperCandidates.find((t) => t.id === timekeeperId)
  const filteredKeeperCandidates = keeperCandidates.filter((t) =>
    t.title.toLowerCase().includes(keeperQuery.trim().toLowerCase()),
  )

  useEffect(() => {
    const t = title.trim()
    if (!t) {
      setEmojiOptions(initial.emoji ? [initial.emoji] : [])
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      setEmojiLoading(true)
      try {
        const emojis = await api.tasks.suggestEmojis(t)
        if (cancelled) return
        setEmojiOptions(emojis)
        setEmoji((prev) => prev || emojis[0] || '')
      } catch (e) {
        console.warn('emoji suggest failed', e)
      } finally {
        if (!cancelled) setEmojiLoading(false)
      }
    }, 500)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [title, api, initial.emoji])

  const dayDiff = Math.round(
    (dueDate.getTime() - newSafeDate(dateString(new Date())).getTime()) /
      (1000 * 60 * 60 * 24),
  )
  const dayDiffPhrase = formatDueDistance(dayDiff)

  const shiftDueDays = (deltaDays: number) => {
    const d = new Date(dueDate)
    d.setDate(d.getDate() + deltaDays)
    setDueDate(newSafeDate(dateString(d)))
  }
  const bumpTimeFrame = (delta: number) => {
    const next = Math.max(0, Math.round(timeFrame) + delta)
    setTimeFrame(next)
    // Keep the XOR invariant: positive timeFrame implies no keeper.
    if (next > 0 && timekeeperId !== null) setTimekeeperId(null)
  }
  const [showCustomEmoji, setShowCustomEmoji] = useState(false)
  const [customEmoji, setCustomEmoji] = useState('')
  useReportDirty(
    {
      title,
      emoji,
      customEmoji,
      showCustomEmoji,
      due: dateString(dueDate),
      dueTime,
      chosenStrictDeadline,
      waitsForDue,
      repeat,
      repeatInterval,
      repeatUnit,
      repeatWeekdays,
      timeFrame,
      timekeeperId,
      timeframeType,
      rolling,
      repeatExceptions,
      repeatUntil,
      subtasks: subtasks.map(({ _key, ...s }) => s),
      hasSubtasks,
      tags,
      tagDraft,
      keeperQuery,
      // An open picker sheet counts too: a refill must not yank it away.
      openSheet,
    },
    onDirtyChange,
  )
  const quickDue = (deltaDays: number) => {
    const d = new Date()
    d.setDate(d.getDate() + deltaDays)
    // Normalize to local midnight so dayDiff (and its phrase) match the
    // picker's behavior — a wall-clock time skews the day-distance label.
    setDueDate(newSafeDate(dateString(d)))
  }
  const dueQuickOptions = [
    { label: 'Today', delta: 0 },
    { label: 'Tomorrow', delta: 1 },
    { label: '+1 wk', delta: 7 },
  ].map((o) => {
    const d = new Date()
    d.setDate(d.getDate() + o.delta)
    return { ...o, due: dateString(d) }
  })

  const repeatSummary =
    repeat === 'No Repeat'
      ? 'Never'
      : repeat === 'Custom'
        ? `every ${repeatInterval} ${repeatUnit}${repeatInterval === 1 ? '' : 's'}`
        : repeat.toLowerCase()

  // The picker opens a month after the due date when no until date is set.
  const repeatUntilAsDate = repeatUntil
    ? newSafeDate(repeatUntil)
    : new Date(
        dueDate.getFullYear(),
        dueDate.getMonth() + 1,
        dueDate.getDate(),
      )
  const repeatUntilSummary = repeatUntil
    ? format(newSafeDate(repeatUntil), 'EEEE, LLL d')
    : 'repeats forever'

  const displayedMinutes = Math.ceil(timeFrame)
  const timeSummary =
    timeFrame === 0 ? '0 min (tracked elsewhere)' : `${displayedMinutes} min`

  const dueTimeAsDate = dueTime
    ? newSafeDateTime('2000-1-1', dueTime)
    : new Date(2000, 0, 1, 9, 0)
  const dueTimeSummary = dueTime ? format(dueTimeAsDate, 'HH:mm') : 'None'

  const submit = () => {
    const parsed = taskInputSchema.safeParse({
      title,
      emoji,
      due: dateString(dueDate),
      dueTime,
      strictDeadline,
      canDoEarly: !waitsForDue,
      surface: waitsForDue ? 'due' : 'counting',
      repeat,
      repeatInterval,
      repeatUnit,
      repeatWeekdays,
      timeFrame,
      timekeeperId,
      timeframeType,
      rolling,
      repeatExceptions: sanitizeRepeatExceptions(repeatExceptions),
      repeatUntil: repeat === 'No Repeat' ? null : repeatUntil,
      // A blank step nobody typed into isn't a step.
      subtasks: subtasks.filter((s) => s.done || s.title.trim() !== ''),
      tags,
    })
    if (!parsed.success) {
      const flat: Record<string, string> = {}
      for (const issue of parsed.error.issues) {
        const k = issue.path.join('.') || '_'
        if (!flat[k]) flat[k] = issue.message
      }
      setErrors(flat)
      return
    }
    setErrors({})
    onSubmit(parsed.data)
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: 32,
          gap: 20,
        }}
      >
        {errorMessage && (
          <Text
            accessibilityLiveRegion="assertive"
            style={{ color: OVERDUE, fontSize: 14, marginTop: 4 }}
          >
            {errorMessage}
          </Text>
        )}

        <Field label="Title">
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="Do this thing"
            placeholderTextColor="#3f3f46"
            autoFocus={!initial.title}
            style={{
              fontFamily: 'JetBrainsMono_400Regular',
              fontSize: 30,
              lineHeight: 36,
              color: '#fafafa',
              borderBottomWidth: 1,
              borderBottomColor: '#3f3f46',
              paddingVertical: 8,
            }}
          />
          {errors.title && <FieldError msg={errors.title} />}
        </Field>

        <Field label="Tags" trailing="optional">
          {tags.length > 0 && (
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                gap: 6,
                marginBottom: 8,
              }}
            >
              {tags.map((t) => (
                <View
                  key={t}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    borderWidth: 1,
                    borderColor: '#3f3f46',
                    backgroundColor: '#18181b',
                    borderRadius: 999,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                  }}
                >
                  <Text
                    style={{
                      color: '#e4e4e7',
                      fontSize: 13,
                      fontFamily: 'JetBrainsMono_400Regular',
                    }}
                  >
                    {t}
                  </Text>
                  <Pressable
                    onPress={() => setTags(tags.filter((x) => x !== t))}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove tag ${t}`}
                    hitSlop={6}
                  >
                    <Text style={{ color: '#71717a', fontSize: 13 }}>✕</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}
          <TextInput
            value={tagDraft}
            onChangeText={(text) => {
              if (text.endsWith(',')) {
                setTagDraft(text.slice(0, -1))
                addTagFrom(text.slice(0, -1))
                return
              }
              setTagDraft(text)
            }}
            onKeyPress={({ nativeEvent }) => {
              if (nativeEvent.key === 'Backspace' && tagDraft === '') {
                setTags((arr) => arr.slice(0, -1))
              }
            }}
            onSubmitEditing={addTag}
            onBlur={addTag}
            blurOnSubmit={false}
            placeholder="Add a tag…"
            placeholderTextColor="#3f3f46"
            autoCapitalize="none"
            returnKeyType="done"
            style={{
              fontFamily: 'JetBrainsMono_400Regular',
              fontSize: 15,
              color: '#e4e4e7',
              borderWidth: 1,
              borderColor: '#27272a',
              borderRadius: 10,
              backgroundColor: 'rgba(24,24,27,0.4)',
              paddingHorizontal: 12,
              paddingVertical: 10,
            }}
          />
          {errors.tags && <FieldError msg={errors.tags} />}
        </Field>

        <Field
          label="Emoji"
          trailing={
            emojiLoading
              ? 'suggesting…'
              : emojiOptions.length > 0
                ? '✨ suggested by Claude'
                : 'type a title for suggestions'
          }
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {emojiOptions.map((e, i) => {
              const selected = e === emoji
              return (
                <Pressable
                  key={`${e}-${i}`}
                  onPress={() => setEmoji(e)}
                  style={{
                    width: 48,
                    height: 48,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: selected ? '#f4f4f5' : '#27272a',
                    backgroundColor: selected
                      ? 'rgba(244,244,245,0.1)'
                      : 'rgba(24,24,27,0.6)',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ fontSize: 24 }}>{e}</Text>
                </Pressable>
              )
            })}
            {showCustomEmoji ? (
              <TextInput
                value={customEmoji}
                onChangeText={(text) => {
                  setCustomEmoji(text)
                  if (text.trim()) setEmoji(text.trim())
                }}
                maxLength={16}
                autoFocus
                accessibilityLabel="Custom emoji"
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor:
                    customEmoji && emoji === customEmoji.trim()
                      ? '#f4f4f5'
                      : '#27272a',
                  backgroundColor: 'rgba(24,24,27,0.6)',
                  textAlign: 'center',
                  fontSize: 24,
                  color: '#fafafa',
                }}
              />
            ) : (
              <Pressable
                onPress={() => setShowCustomEmoji(true)}
                accessibilityRole="button"
                accessibilityLabel="Enter a custom emoji"
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderStyle: 'dashed',
                  borderColor: '#3f3f46',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: '#71717a', fontSize: 20 }}>＋</Text>
              </Pressable>
            )}
            {emojiLoading && (
              <View
                style={{
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 6,
                }}
              >
                <ActivityIndicator size="small" color="#71717a" />
              </View>
            )}
          </View>
          {errors.emoji && <FieldError msg={errors.emoji} />}
        </Field>

        <Field label="Due date">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <DayStepButton
              label="−"
              accessibilityLabel="One day earlier"
              onPress={() => shiftDueDays(-1)}
            />
            <View style={{ flex: 1 }}>
              <SettingRow
                value={`${format(dueDate, 'EEEE, LLL d')}`}
                sub={dayDiffPhrase}
                onPress={() => setOpenSheet('date')}
              />
            </View>
            <DayStepButton
              label="＋"
              accessibilityLabel="One day later"
              onPress={() => shiftDueDays(1)}
            />
          </View>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: 6,
              marginTop: 8,
            }}
          >
            {dueQuickOptions.map((o) => {
              const active = dateString(dueDate) === o.due
              return (
                <Pressable
                  key={o.label}
                  onPress={() => quickDue(o.delta)}
                  style={{
                    borderWidth: 1,
                    borderColor: active ? '#f4f4f5' : '#27272a',
                    backgroundColor: active ? '#fafafa' : 'rgba(24,24,27,0.6)',
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 999,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: 'JetBrainsMono_400Regular',
                      fontSize: 13,
                      color: active ? '#0a0a0a' : '#a1a1aa',
                    }}
                  >
                    {o.label}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </Field>

        <Field label="Due time?">
          <SettingRow
            value={dueTimeSummary}
            sub={dueTime ? `ranks to top once ${dueTimeSummary}` : 'optional'}
            onPress={() => setOpenSheet('dueTime')}
          />
        </Field>

        <Field label="Repeat">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {repeatOptions.map((r) => {
              const active = repeat === r
              return (
                <Pressable
                  key={r}
                  onPress={() => chooseRepeat(r)}
                  style={{
                    borderWidth: 1,
                    borderColor: active ? '#f4f4f5' : '#27272a',
                    backgroundColor: active ? '#fafafa' : 'rgba(24,24,27,0.6)',
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 999,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: 'JetBrainsMono_400Regular',
                      fontSize: 13,
                      color: active ? '#0a0a0a' : '#a1a1aa',
                    }}
                  >
                    {r}
                  </Text>
                </Pressable>
              )
            })}
          </View>
          {(repeat === 'Weekly' ||
            (repeat === 'Custom' && repeatUnit === 'week')) && (
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 12 }}>
              {dayShort.map((d, i) => {
                const on = repeatWeekdays[i]
                return (
                  <Pressable
                    key={d}
                    onPress={() =>
                      setRepeatWeekdays(
                        (s) =>
                          s.map((v, idx) =>
                            idx === i ? !v : v,
                          ) as RepeatWeekdays,
                      )
                    }
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 18,
                      borderWidth: 1,
                      borderColor: on ? '#f4f4f5' : '#27272a',
                      backgroundColor: on ? '#fafafa' : 'transparent',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: 'JetBrainsMono_400Regular',
                        fontSize: 12,
                        color: on ? '#0a0a0a' : '#a1a1aa',
                      }}
                    >
                      {d}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          )}
          {repeat === 'Custom' && (
            <View style={{ marginTop: 12 }}>
              <SettingRow
                value={`every ${repeatInterval} ${repeatUnit}${repeatInterval === 1 ? '' : 's'}`}
                sub="tap to change interval"
                onPress={() => setOpenSheet('repeat')}
              />
            </View>
          )}
          {repeat !== 'No Repeat' && (
            <View style={{ marginTop: 12 }}>
              <SettingRow
                value={
                  repeatUntil ? `until ${repeatUntilSummary}` : repeatUntilSummary
                }
                sub={
                  repeatUntil
                    ? `last one on or before ${repeatUntilSummary} — then it stops repeating`
                    : 'repeat until — optional'
                }
                onPress={() => setOpenSheet('repeatUntil')}
              />
              {errors.repeatUntil && <FieldError msg={errors.repeatUntil} />}
            </View>
          )}
        </Field>

        <Field label="Time frame">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <StepButton label="−15" onPress={() => bumpTimeFrame(-15)} />
            <StepButton label="−1" onPress={() => bumpTimeFrame(-1)} />
            <View
              style={{
                flex: 1,
                alignItems: 'center',
                borderWidth: 1,
                borderColor: '#27272a',
                borderRadius: 10,
                backgroundColor: 'rgba(24,24,27,0.4)',
                paddingVertical: 10,
              }}
            >
              <Text
                style={{
                  fontFamily: 'JetBrainsMono_400Regular',
                  fontSize: 16,
                  color: '#fafafa',
                  fontVariant: ['tabular-nums'],
                }}
              >
                {displayedMinutes}
              </Text>
            </View>
            <StepButton label="＋1" onPress={() => bumpTimeFrame(1)} />
            <StepButton label="＋15" onPress={() => bumpTimeFrame(15)} />
          </View>
          <Text
            style={{
              marginTop: 6,
              fontFamily: 'JetBrainsMono_400Regular',
              fontSize: 12,
              color: '#71717a',
            }}
          >
            {timeFrame === 0 ? 'tracked under another task' : 'minutes'}
          </Text>
        </Field>

        {timeFrame > 0 ? (
          // One-off tasks don't choose: they're stored fluid (ADR-0008).
          repeat !== 'No Repeat' && (
            <Field label="Time frame type">
              <View style={{ gap: 8 }}>
                <TimeframeTypeOption
                  active={timeframeType === 'fluid'}
                  label="Fluid — measured time"
                  description="The time frame is a live estimate. Each completion self-tunes the value via a 14-day rolling average. Best when you want a realistic recurring estimate (workout, design review)."
                  isDefault
                  onPress={() => setTimeframeType('fluid')}
                />
                <TimeframeTypeOption
                  active={timeframeType === 'fixed'}
                  label="Fixed — target time"
                  description="The time frame is the goal. If you overshoot, the extra carries over to the next instance. Best for habits where the time itself is the point (read 30 min/day)."
                  onPress={() => setTimeframeType('fixed')}
                />
              </View>
            </Field>
          )
        ) : (
          <Field
            label="Tracked under"
            trailing={selectedKeeper ? undefined : 'pick a keeper'}
          >
            <SettingRow
              value={
                selectedKeeper
                  ? `${selectedKeeper.emoji} ${selectedKeeper.title}`
                  : 'No keeper selected'
              }
              sub={
                selectedKeeper
                  ? `${Math.ceil(selectedKeeper.timeFrame)}m timer covers this task`
                  : 'tap to pick a fixed task whose timer covers this one'
              }
              onPress={() => setOpenSheet('keeper')}
            />
            {errors.timekeeperId && (
              <Text style={{ color: OVERDUE, fontSize: 12, marginTop: 6 }}>
                {errors.timekeeperId}
              </Text>
            )}
          </Field>
        )}

        {timeFrame > 0 &&
          repeat !== 'No Repeat' &&
          timeframeType === 'fluid' && (
            <Field label="Rolling?">
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  paddingVertical: 4,
                }}
              >
                <RNSwitch
                  accessibilityLabel="Rolling"
                  value={rolling}
                  onValueChange={setRolling}
                  trackColor={{ false: '#27272a', true: ACCENT }}
                  thumbColor="#fafafa"
                />
                <Text
                  style={{
                    fontFamily: 'JetBrainsMono_400Regular',
                    fontSize: 13,
                    color: '#71717a',
                    flexShrink: 1,
                  }}
                >
                  {rolling
                    ? 'next repeat counts from when you finish — running late never adds debt'
                    : 'next repeat counts from the due date — missed time stays owed'}
                </Text>
              </View>
            </Field>
          )}

        {repeat !== 'No Repeat' && (
          <Field label="Except">
            <RepeatExceptionsField
              value={repeatExceptions}
              onChange={setRepeatExceptions}
            />
          </Field>
        )}

        <Field label="Strict deadline?">
          <View style={{ alignItems: 'flex-start', paddingVertical: 4 }}>
            <RNSwitch
              accessibilityLabel="Strict deadline"
              value={strictDeadline}
              onValueChange={setChosenStrictDeadline}
              trackColor={{ false: '#27272a', true: ACCENT }}
              thumbColor="#fafafa"
            />
          </View>
        </Field>

        <Field label="Waits until due?">
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingVertical: 4,
            }}
          >
            <RNSwitch
              accessibilityLabel="Waits until due"
              value={waitsForDue}
              onValueChange={setWaitsForDue}
              trackColor={{ false: '#27272a', true: ACCENT }}
              thumbColor="#fafafa"
            />
            <Text
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                fontSize: 13,
                color: '#71717a',
                flexShrink: 1,
              }}
            >
              {waitsForDue
                ? 'stays out of Top Tasks until its due date'
                : 'surfaces once it counts toward the daily target'}
            </Text>
          </View>
        </Field>

        <Field
          label="Subtasks"
          trailing={hasSubtasks ? '▲▼ to reorder · ✕ to remove' : undefined}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingVertical: 4,
            }}
          >
            <Text
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                fontSize: 14,
                color: '#a1a1aa',
              }}
            >
              Use subtasks
            </Text>
            <RNSwitch
              value={hasSubtasks}
              onValueChange={(v) => {
                if (!v && subtasks.length > 0) {
                  Alert.alert(
                    'Remove subtasks?',
                    'This will clear all subtasks.',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Remove',
                        style: 'destructive',
                        onPress: () => {
                          setSubtasks([])
                          setHasSubtasks(false)
                        },
                      },
                    ],
                  )
                  return
                }
                if (!v) setSubtasks([])
                else if (subtasks.length === 0)
                  setSubtasks([{ done: false, title: '', _key: newKey() }])
                setHasSubtasks(v)
              }}
              trackColor={{ false: '#27272a', true: ACCENT }}
              thumbColor="#fafafa"
            />
          </View>
          {hasSubtasks && (
            <View style={{ marginTop: 12, gap: 6 }}>
              {subtasks.map((s, i) => (
                <View
                  key={s._key}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: '#27272a',
                    backgroundColor: 'rgba(24,24,27,0.4)',
                  }}
                >
                  <View style={{ gap: 2 }}>
                    <Pressable
                      onPress={() =>
                        i > 0 &&
                        setSubtasks((arr) => {
                          const next = [...arr]
                          ;[next[i - 1], next[i]] = [next[i], next[i - 1]]
                          return next
                        })
                      }
                      disabled={i === 0}
                      hitSlop={6}
                      accessibilityLabel={`Move subtask ${i + 1} up`}
                    >
                      <Text
                        style={{
                          color: i === 0 ? '#27272a' : '#52525b',
                          fontSize: 11,
                        }}
                      >
                        ▲
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() =>
                        setSubtasks((arr) => {
                          if (i >= arr.length - 1) return arr
                          const next = [...arr]
                          ;[next[i], next[i + 1]] = [next[i + 1], next[i]]
                          return next
                        })
                      }
                      disabled={i === subtasks.length - 1}
                      hitSlop={6}
                      accessibilityLabel={`Move subtask ${i + 1} down`}
                    >
                      <Text
                        style={{
                          color:
                            i === subtasks.length - 1 ? '#27272a' : '#52525b',
                          fontSize: 11,
                        }}
                      >
                        ▼
                      </Text>
                    </Pressable>
                  </View>
                  <TextInput
                    value={s.title}
                    onChangeText={(text) =>
                      setSubtasks((arr) =>
                        arr.map((x, idx) =>
                          idx === i ? { ...x, title: text } : x,
                        ),
                      )
                    }
                    placeholder={`Subtask ${i + 1}`}
                    placeholderTextColor="#3f3f46"
                    accessibilityLabel={`Subtask ${i + 1}`}
                    autoFocus={i === autoFocusIndex}
                    style={{
                      flex: 1,
                      fontFamily: 'JetBrainsMono_400Regular',
                      color: '#fafafa',
                      fontSize: 15,
                    }}
                  />
                  <Pressable
                    onPress={() =>
                      setSubtasks((arr) => arr.filter((_, idx) => idx !== i))
                    }
                    hitSlop={8}
                  >
                    <Text style={{ color: '#52525b', fontSize: 16 }}>✕</Text>
                  </Pressable>
                </View>
              ))}
              <Pressable
                onPress={() =>
                  setSubtasks((s) => [
                    ...s,
                    { done: false, title: '', _key: newKey() },
                  ])
                }
                style={{
                  alignSelf: 'flex-start',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: '#3f3f46',
                  borderStyle: 'dashed',
                }}
              >
                <Text style={{ color: '#a1a1aa', fontSize: 15 }}>+</Text>
                <Text
                  style={{
                    fontFamily: 'JetBrainsMono_400Regular',
                    color: '#a1a1aa',
                    fontSize: 13,
                  }}
                >
                  Add subtask
                </Text>
              </Pressable>
            </View>
          )}
        </Field>
      </ScrollView>

      <View
        style={{
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 24,
          backgroundColor: 'rgba(10,10,10,0.95)',
          borderTopWidth: 1,
          borderTopColor: '#18181b',
          flexDirection: 'row',
          gap: 10,
        }}
      >
        {onDelete && (
          <Pressable
            onPress={onDelete}
            style={{
              width: 48,
              height: 48,
              borderRadius: 24,
              borderWidth: 1,
              borderColor: 'rgba(251,113,133,0.3)',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ color: OVERDUE, fontSize: 18 }}>✕</Text>
          </Pressable>
        )}
        <Pressable
          onPress={submit}
          disabled={isSaving}
          style={({ pressed }) => ({
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingVertical: 14,
            borderRadius: 999,
            backgroundColor: pressed ? '#e4e4e7' : '#fafafa',
            opacity: isSaving ? 0.5 : 1,
          })}
        >
          {isSaving ? (
            <ActivityIndicator color="#0a0a0a" />
          ) : (
            <Text
              style={{
                fontFamily: 'JetBrainsMono_700Bold',
                color: '#0a0a0a',
                fontSize: 16,
                letterSpacing: 0.5,
              }}
            >
              {initial.title ? 'Save' : 'Create task'}
            </Text>
          )}
        </Pressable>
      </View>

      <Sheet
        open={openSheet === 'date'}
        onClose={() => setOpenSheet(null)}
        title="Due date"
      >
        <DateTimePicker
          value={dueDate}
          mode="date"
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          themeVariant="dark"
          onChange={(_, selected) => {
            if (Platform.OS !== 'ios') setOpenSheet(null)
            if (selected) setDueDate(selected)
          }}
        />
      </Sheet>

      <Sheet
        open={openSheet === 'dueTime'}
        onClose={() => setOpenSheet(null)}
        title="Due time"
      >
        <View style={{ alignItems: 'center', gap: 16, paddingVertical: 24 }}>
          <Text
            style={{
              fontFamily: 'JetBrainsMono_700Bold',
              fontSize: 28,
              color: '#fafafa',
            }}
          >
            {dueTimeSummary}
          </Text>
          <DateTimePicker
            value={dueTimeAsDate}
            mode="time"
            display={Platform.OS === 'ios' ? 'spinner' : 'default'}
            themeVariant="dark"
            onChange={(_, selected) => {
              if (Platform.OS !== 'ios') setOpenSheet(null)
              if (!selected) return
              const hh = String(selected.getHours()).padStart(2, '0')
              const mm = String(selected.getMinutes()).padStart(2, '0')
              setDueTime(`${hh}:${mm}`)
            }}
          />
          {dueTime !== null && (
            <Pressable
              onPress={() => {
                setDueTime(null)
                setOpenSheet(null)
              }}
              style={{
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: '#27272a',
                backgroundColor: 'rgba(24,24,27,0.6)',
              }}
            >
              <Text
                style={{
                  fontFamily: 'JetBrainsMono_400Regular',
                  color: '#fafafa',
                }}
              >
                Remove time
              </Text>
            </Pressable>
          )}
        </View>
      </Sheet>

      <Sheet
        open={openSheet === 'repeatUntil'}
        onClose={() => setOpenSheet(null)}
        title="Repeat until"
      >
        <View style={{ alignItems: 'center', gap: 16, paddingBottom: 24 }}>
          <DateTimePicker
            value={repeatUntilAsDate}
            mode="date"
            minimumDate={dueDate}
            display={Platform.OS === 'ios' ? 'inline' : 'default'}
            themeVariant="dark"
            onChange={(_, selected) => {
              if (Platform.OS !== 'ios') setOpenSheet(null)
              if (selected) setRepeatUntil(dateString(selected))
            }}
          />
          {repeatUntil !== null && (
            <Pressable
              onPress={() => {
                setRepeatUntil(null)
                setOpenSheet(null)
              }}
              style={{
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: '#27272a',
                backgroundColor: 'rgba(24,24,27,0.6)',
              }}
            >
              <Text
                style={{
                  fontFamily: 'JetBrainsMono_400Regular',
                  color: '#fafafa',
                }}
              >
                Repeat forever
              </Text>
            </Pressable>
          )}
        </View>
      </Sheet>

      <Sheet
        open={openSheet === 'repeat'}
        onClose={() => setOpenSheet(null)}
        title="Custom repeat"
      >
        <View style={{ paddingHorizontal: 20, paddingVertical: 16, gap: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                color: '#a1a1aa',
                fontSize: 14,
              }}
            >
              every
            </Text>
            <TextInput
              keyboardType="numeric"
              value={String(repeatInterval)}
              onChangeText={(t) =>
                setRepeatInterval(Math.max(1, parseInt(t) || 1))
              }
              style={{
                width: 64,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: '#27272a',
                backgroundColor: 'rgba(24,24,27,0.6)',
                textAlign: 'center',
                fontFamily: 'JetBrainsMono_400Regular',
                color: '#fafafa',
              }}
            />
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {repeatUnits.map((u) => {
                const active = repeatUnit === u
                return (
                  <Pressable
                    key={u}
                    onPress={() => setRepeatUnit(u)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: active ? '#f4f4f5' : '#27272a',
                      backgroundColor: active
                        ? '#fafafa'
                        : 'rgba(24,24,27,0.6)',
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: 'JetBrainsMono_400Regular',
                        color: active ? '#0a0a0a' : '#a1a1aa',
                        fontSize: 13,
                      }}
                    >
                      {u}s
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          </View>
        </View>
      </Sheet>

      <Sheet
        open={openSheet === 'keeper'}
        onClose={() => setOpenSheet(null)}
        title="Tracked under"
      >
        <View
          style={{
            paddingHorizontal: 20,
            paddingTop: 12,
            paddingBottom: 24,
            gap: 8,
          }}
        >
          <TextInput
            value={keeperQuery}
            onChangeText={setKeeperQuery}
            placeholder="Search tasks…"
            placeholderTextColor="#3f3f46"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Search keeper candidates"
            style={{
              fontFamily: 'JetBrainsMono_400Regular',
              fontSize: 15,
              color: '#e4e4e7',
              borderWidth: 1,
              borderColor: '#27272a',
              borderRadius: 10,
              backgroundColor: 'rgba(24,24,27,0.4)',
              paddingHorizontal: 12,
              paddingVertical: 10,
            }}
          />
          {filteredKeeperCandidates.length === 0 ? (
            <Text style={{ color: '#71717a', fontSize: 13 }}>
              {allTasksQuery.isPending
                ? 'Loading…'
                : keeperQuery
                  ? 'No matching keepers.'
                  : 'No matching keepers. Create one with a positive time frame first.'}
            </Text>
          ) : (
            filteredKeeperCandidates.map((t) => {
              const selected = timekeeperId === t.id
              return (
                <Pressable
                  key={t.id}
                  onPress={() => {
                    setTimekeeperId(t.id)
                    setOpenSheet(null)
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: selected ? '#f4f4f5' : '#27272a',
                    backgroundColor: selected
                      ? 'rgba(244,244,245,0.1)'
                      : 'rgba(24,24,27,0.4)',
                  }}
                >
                  <Text style={{ fontSize: 22, lineHeight: 24 }}>
                    {t.emoji}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontFamily: 'JetBrainsMono_400Regular',
                      color: '#fafafa',
                      fontSize: 15,
                    }}
                  >
                    {t.title}
                  </Text>
                  <Text
                    style={{
                      fontFamily: 'JetBrainsMono_400Regular',
                      color: '#71717a',
                      fontSize: 13,
                    }}
                  >
                    {Math.ceil(t.timeFrame)}m
                  </Text>
                </Pressable>
              )
            })
          )}
        </View>
      </Sheet>
    </KeyboardAvoidingView>
  )
}

function StepButton({
  label,
  onPress,
  accessibilityLabel,
}: {
  label: string
  onPress: () => void
  accessibilityLabel?: string
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      style={({ pressed }) => ({
        borderWidth: 1,
        borderColor: pressed ? '#52525b' : '#27272a',
        backgroundColor: 'rgba(24,24,27,0.6)',
        borderRadius: 10,
        paddingHorizontal: 10,
        paddingVertical: 10,
      })}
    >
      <Text
        style={{
          fontFamily: 'JetBrainsMono_400Regular',
          fontSize: 14,
          color: '#a1a1aa',
        }}
      >
        {label}
      </Text>
    </Pressable>
  )
}

function DayStepButton({
  label,
  onPress,
  accessibilityLabel,
}: {
  label: string
  onPress: () => void
  accessibilityLabel: string
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => ({
        width: 40,
        height: 40,
        borderRadius: 20,
        borderWidth: 1,
        borderColor: pressed ? '#52525b' : '#27272a',
        alignItems: 'center',
        justifyContent: 'center',
      })}
    >
      <Text style={{ color: '#d4d4d8', fontSize: 16 }}>{label}</Text>
    </Pressable>
  )
}

function TimeframeTypeOption({
  active,
  label,
  description,
  isDefault = false,
  onPress,
}: {
  active: boolean
  label: string
  description: string
  isDefault?: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: active ? '#f4f4f5' : '#27272a',
        backgroundColor: active
          ? 'rgba(244,244,245,0.1)'
          : 'rgba(24,24,27,0.4)',
        paddingHorizontal: 14,
        paddingVertical: 12,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View
          style={{
            width: 12,
            height: 12,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: active ? '#fafafa' : '#52525b',
            backgroundColor: active ? '#fafafa' : 'transparent',
          }}
        />
        <Text
          style={{
            fontFamily: 'JetBrainsMono_700Bold',
            color: '#fafafa',
            fontSize: 15,
          }}
        >
          {label}
        </Text>
        {isDefault && (
          <View
            style={{
              borderRadius: 999,
              borderWidth: 1,
              borderColor: '#3f3f46',
              paddingHorizontal: 8,
              paddingVertical: 2,
            }}
          >
            <Text
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                fontSize: 10,
                letterSpacing: 1,
                color: '#a1a1aa',
              }}
            >
              DEFAULT
            </Text>
          </View>
        )}
      </View>
      <Text
        style={{
          marginTop: 4,
          marginLeft: 20,
          fontFamily: 'JetBrainsMono_400Regular',
          color: '#71717a',
          fontSize: 12,
          lineHeight: 16,
        }}
      >
        {description}
      </Text>
    </Pressable>
  )
}

function Field({
  label,
  trailing,
  children,
}: {
  label: string
  trailing?: string
  children: ReactNode
}) {
  return (
    <View>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          marginBottom: 8,
        }}
      >
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 11,
            letterSpacing: 2.5,
            textTransform: 'uppercase',
            color: '#71717a',
          }}
        >
          {label}
        </Text>
        {trailing && (
          <Text
            style={{
              fontFamily: 'JetBrainsMono_400Regular',
              fontSize: 11,
              color: '#52525b',
            }}
          >
            {trailing}
          </Text>
        )}
      </View>
      {children}
    </View>
  )
}

function SettingRow({
  value,
  sub,
  onPress,
}: {
  value: string
  sub?: string
  onPress: () => void
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => ({
        borderWidth: 1,
        borderColor: '#27272a',
        backgroundColor: pressed ? 'rgba(24,24,27,0.9)' : 'rgba(24,24,27,0.6)',
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: 12,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
      })}
    >
      <View style={{ flex: 1 }}>
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            color: '#fafafa',
            fontSize: 15,
          }}
        >
          {value}
        </Text>
        {sub && (
          <Text
            style={{
              fontFamily: 'JetBrainsMono_400Regular',
              color: '#71717a',
              fontSize: 12,
              marginTop: 2,
            }}
          >
            {sub}
          </Text>
        )}
      </View>
      <Text style={{ color: '#52525b', fontSize: 15 }}>▸</Text>
    </Pressable>
  )
}

function FieldError({ msg }: { msg: string }) {
  return (
    <Text
      style={{
        marginTop: 6,
        fontFamily: 'JetBrainsMono_400Regular',
        color: OVERDUE,
        fontSize: 12,
      }}
    >
      {msg}
    </Text>
  )
}

function Sheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
}) {
  return (
    <Modal
      visible={open}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <SafeAreaView style={{ flex: 1, backgroundColor: '#0a0a0a' }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 20,
            paddingVertical: 14,
            borderBottomWidth: 1,
            borderBottomColor: '#18181b',
          }}
        >
          <Text
            style={{
              fontFamily: 'JetBrainsMono_700Bold',
              fontSize: 15,
              letterSpacing: 2,
              textTransform: 'uppercase',
              color: '#fafafa',
            }}
          >
            {title}
          </Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={{ color: '#a1a1aa', fontSize: 18 }}>✕</Text>
          </Pressable>
        </View>
        <ScrollView>{children}</ScrollView>
      </SafeAreaView>
    </Modal>
  )
}
