import { formatDaysAgo } from '@dtn/shared/format'
import { dateString } from '@dtn/shared/helpers'
import { useHistory, useStats } from '@dtn/shared/queries'
import {
  historyDayTotals,
  historyRowTime,
  type HistoryRowTime,
} from '@dtn/shared/history-time'
import { DAY_MS, minutesToHours } from '@dtn/shared/time'
import { type HistoryEntry } from '@dtn/shared/types'
import DateTimePicker from '@react-native-community/datetimepicker'
import { Stack } from 'expo-router'
import { format } from 'date-fns'
import { useCallback, useState } from 'react'
import {
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
  type ViewStyle,
} from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'

import { ErrorState } from '../../components/ErrorState'
import { TaskListSkeleton } from '../../components/Skeleton'
import { PageHeading } from '../../components/PageHeading'
import { usePullRefresh } from '../../hooks/usePullRefresh'

const ACCENT = '#34d399'
const OVERDUE = '#fb7185'
const STREAK = '#f59e0b'
// Planned vs tracked on a row: over plan amber, under plan sky.
const OVER_PLAN = '#fbbf24'
const UNDER_PLAN = '#7dd3fc'

// 760 → "12h 40m", 120 → "2h".
const hoursMinutes = (minutes: number) => {
  const rounded = Math.round(minutes)
  const h = Math.floor(rounded / 60)
  const m = rounded % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

// "only took 0h04"; a task finished with nothing on its timer says so.
const underPlanLabel = (trackedMinutes: number) =>
  Math.round(trackedMinutes) === 0
    ? 'no time tracked'
    : `only took ${minutesToHours(trackedMinutes)}`

const SWIPE_THRESHOLD = 50

export default function History() {
  const [daysAgo, setDaysAgo] = useState(0)
  const [pickerOpen, setPickerOpen] = useState(false)
  const jumpToDate = (picked: Date) => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const p = new Date(picked)
    p.setHours(0, 0, 0, 0)
    const diff = Math.round((today.getTime() - p.getTime()) / DAY_MS)
    setDaysAgo(Math.max(0, diff))
  }

  const goOlder = useCallback(() => setDaysAgo((d) => d + 1), [])
  const goNewer = useCallback(() => setDaysAgo((d) => Math.max(0, d - 1)), [])

  const dayDate = new Date(Date.now() - daysAgo * DAY_MS)
  const dateKey = dateString(dayDate)
  const isCurrentDay = daysAgo === 0

  const historyQuery = useHistory(dateKey)
  const { refreshing, onRefresh } = usePullRefresh(historyQuery.refetch)
  const stats = useStats()
  const dayStat = stats.data?.heatmap.find((h) => h.date === dateKey)
  const targetHit = dayStat?.hit ?? null

  const swipe = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-20, 20])
    .failOffsetY([-15, 15])
    .onEnd((e) => {
      if (e.translationX > SWIPE_THRESHOLD) goOlder()
      else if (e.translationX < -SWIPE_THRESHOLD) goNewer()
    })

  const entries = historyQuery.data ?? []
  // Counted = what went to the progress bar (each row's plan or tracked
  // time, whichever is bigger); tracked = the time actually on the timers.
  const { trackedMinutes, countedMinutes, tagMinutes } =
    historyDayTotals(entries)

  const maxTagMin = tagMinutes[0]?.[1] ?? 0

  const relLabel = formatDaysAgo(daysAgo)

  return (
    <View style={{ flex: 1, backgroundColor: '#0a0a0a' }}>
      <Stack.Screen options={{ headerShown: false }} />
      <GestureDetector gesture={swipe}>
        <View style={{ flex: 1 }}>
          <PageHeading eyebrow="past completions">History</PageHeading>

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 20,
              paddingBottom: 16,
            }}
          >
            <DateStepperButton
              onPress={goOlder}
              accessibilityLabel="Show the previous day"
            >
              ←
            </DateStepperButton>
            <Pressable
              onPress={() => setPickerOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Jump to a date"
              style={{ alignItems: 'center' }}
            >
              <Text
                style={{
                  fontFamily: 'JetBrainsMono_700Bold',
                  fontSize: 18,
                  color: '#f4f4f5',
                  letterSpacing: 2.5,
                  textTransform: 'uppercase',
                }}
              >
                {format(dayDate, 'EEE · LLL d')}
              </Text>
              <Text
                style={{
                  fontFamily: 'JetBrainsMono_400Regular',
                  fontSize: 11,
                  letterSpacing: 2.5,
                  color: '#71717a',
                  textTransform: 'uppercase',
                  marginTop: 4,
                }}
              >
                {relLabel} · tap to jump
              </Text>
            </Pressable>
            {pickerOpen && (
              <DateTimePicker
                value={dayDate}
                mode="date"
                maximumDate={new Date()}
                onChange={(_, picked) => {
                  setPickerOpen(false)
                  if (picked) jumpToDate(picked)
                }}
              />
            )}
            <DateStepperButton
              onPress={goNewer}
              disabled={daysAgo === 0}
              accessibilityLabel="Show the next day"
            >
              →
            </DateStepperButton>
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingBottom: 24 }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor="#fafafa"
                colors={['#fafafa']}
              />
            }
          >
            <View style={{ paddingHorizontal: 20, marginBottom: 16 }}>
              <View
                style={{
                  borderWidth: 1,
                  borderColor: '#27272a',
                  backgroundColor: 'rgba(24,24,27,0.4)',
                  borderRadius: 16,
                  paddingHorizontal: 20,
                  paddingVertical: 16,
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                }}
              >
                <Stat
                  label="Completed"
                  value={String(entries.length)}
                  unit={entries.length === 1 ? 'task' : 'tasks'}
                />
                <Stat
                  label="Counted"
                  value={hoursMinutes(countedMinutes)}
                  unit=""
                  note={
                    entries.length > 0
                      ? `${hoursMinutes(trackedMinutes)} tracked`
                      : undefined
                  }
                />
                <Stat
                  label="On this day"
                  value={format(dayDate, 'd')}
                  unit={format(dayDate, 'LLL')}
                />
                {isCurrentDay ? (
                  <Stat
                    label="Hit target"
                    value="not yet"
                    unit="⚡"
                    accent={STREAK}
                  />
                ) : targetHit === null ? (
                  <Stat label="Hit target" value="—" unit="" />
                ) : targetHit ? (
                  <Stat
                    label="Hit target"
                    value="yes"
                    unit="✓"
                    accent={ACCENT}
                  />
                ) : (
                  <Stat
                    label="Hit target"
                    value="no"
                    unit="✕"
                    accent={OVERDUE}
                  />
                )}
              </View>
            </View>

            {!historyQuery.isLoading && tagMinutes.length > 0 && (
              <View style={{ gap: 6, paddingHorizontal: 20, marginBottom: 20 }}>
                <Text
                  style={{
                    fontFamily: 'JetBrainsMono_400Regular',
                    fontSize: 11,
                    letterSpacing: 2.5,
                    textTransform: 'uppercase',
                    color: '#71717a',
                    marginBottom: 4,
                  }}
                >
                  Time by tag
                </Text>
                {tagMinutes.map(([tag, m]) => (
                  <View
                    key={tag}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        width: 96,
                        color: '#d4d4d8',
                        fontFamily: 'JetBrainsMono_400Regular',
                        fontSize: 13,
                      }}
                    >
                      #{tag}
                    </Text>
                    <View
                      style={{
                        flex: 1,
                        height: 8,
                        borderRadius: 999,
                        backgroundColor: '#18181b',
                        overflow: 'hidden',
                      }}
                    >
                      <View
                        style={{
                          height: 8,
                          borderRadius: 999,
                          backgroundColor: ACCENT,
                          width:
                            `${maxTagMin > 0 ? (m / maxTagMin) * 100 : 0}%` as ViewStyle['width'],
                        }}
                      />
                    </View>
                    <Text
                      style={{
                        width: 56,
                        textAlign: 'right',
                        color: '#71717a',
                        fontFamily: 'JetBrainsMono_400Regular',
                        fontSize: 13,
                      }}
                    >
                      {minutesToHours(m)}
                    </Text>
                  </View>
                ))}
              </View>
            )}
            {historyQuery.isLoading ? (
              <TaskListSkeleton rows={5} />
            ) : historyQuery.isError && entries.length === 0 ? (
              <View style={{ paddingVertical: 40 }}>
                <ErrorState
                  message="Couldn't load this day's history."
                  onRetry={() => historyQuery.refetch()}
                />
              </View>
            ) : entries.length === 0 ? (
              <Text
                style={{
                  textAlign: 'center',
                  marginTop: 40,
                  color: '#71717a',
                  fontFamily: 'JetBrainsMono_400Regular',
                }}
              >
                Nothing completed.
              </Text>
            ) : (
              <View style={{ gap: 8, paddingHorizontal: 20 }}>
                <Text
                  style={{
                    fontFamily: 'JetBrainsMono_400Regular',
                    fontSize: 11,
                    letterSpacing: 2.5,
                    textTransform: 'uppercase',
                    color: '#71717a',
                    marginBottom: 4,
                  }}
                >
                  {entries.length} completed · sorted by time
                </Text>
                {entries.map((e) => (
                  <CompletedRow key={e.id} entry={e} />
                ))}
              </View>
            )}
          </ScrollView>
        </View>
      </GestureDetector>
    </View>
  )
}

function DateStepperButton({
  children,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  children: string
  onPress: () => void
  disabled?: boolean
  accessibilityLabel: string
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => ({
        width: 40,
        height: 40,
        borderRadius: 20,
        borderWidth: 1,
        borderColor: '#27272a',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.3 : pressed ? 0.6 : 1,
      })}
    >
      <Text style={{ color: '#d4d4d8', fontSize: 16 }}>{children}</Text>
    </Pressable>
  )
}

function Stat({
  label,
  value,
  unit,
  accent,
  note,
}: {
  label: string
  value: string
  unit: string
  note?: string
  accent?: string
}) {
  return (
    <View style={{ width: '50%', paddingVertical: 6 }}>
      <Text
        style={{
          fontFamily: 'JetBrainsMono_400Regular',
          fontSize: 11,
          letterSpacing: 2.5,
          color: '#71717a',
          textTransform: 'uppercase',
        }}
      >
        {label}
      </Text>
      <View
        style={{
          marginTop: 4,
          flexDirection: 'row',
          alignItems: 'baseline',
          gap: 6,
        }}
      >
        <Text
          style={{
            fontFamily: 'JetBrainsMono_700Bold',
            fontSize: 28,
            color: accent ?? '#fafafa',
          }}
        >
          {value}
        </Text>
        {unit ? (
          <Text
            style={{
              fontFamily: 'JetBrainsMono_400Regular',
              fontSize: 13,
              color: '#71717a',
            }}
          >
            {unit}
          </Text>
        ) : null}
      </View>
      {note ? (
        <Text
          style={{
            marginTop: 4,
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 12,
            color: '#71717a',
          }}
        >
          {note}
        </Text>
      ) : null}
    </View>
  )
}

function CompletedRow({ entry }: { entry: HistoryEntry }) {
  const task = entry.taskSnapshot
  const time = historyRowTime(entry)
  const completed = new Date(entry.completedAt)
  const completedLabel = completed.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 20,
        paddingVertical: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: '#27272a',
        backgroundColor: 'rgba(24,24,27,0.6)',
      }}
    >
      <View
        accessibilityElementsHidden={true}
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 28,
          height: 28,
          borderRadius: 13,
          borderWidth: 1,
          borderColor: ACCENT,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text style={{ color: ACCENT, fontSize: 15, lineHeight: 16 }}>✓</Text>
      </View>
      <Text style={{ fontSize: 24, lineHeight: 26 }}>{task.emoji}</Text>
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 18,
            color: '#d4d4d8',
            textDecorationLine: 'line-through',
            textDecorationColor: 'rgba(255,255,255,0.25)',
          }}
        >
          {task.title}
        </Text>
        <View
          style={{
            marginTop: 3,
            flexDirection: 'row',
            flexWrap: 'wrap',
          }}
        >
          <MetaItem>at {completedLabel}</MetaItem>
          {task.dueTime && <MetaItem>due {task.dueTime}</MetaItem>}
          {(task.tags ?? []).map((t) => (
            <MetaItem key={t}>#{t}</MetaItem>
          ))}
        </View>
      </View>
      <RowTime time={time} />
    </View>
  )
}

// The row's right column (design C1): the big number is what counted toward
// the progress bar; the line under it says why it differs from the timer.
function RowTime({ time }: { time: HistoryRowTime }) {
  if (time.countedMinutes <= 0) return null
  const over = time.vsPlan === 'over'
  const under = time.vsPlan === 'under' && time.trackedMinutes !== null
  return (
    <View style={{ alignItems: 'flex-end', flexShrink: 0 }}>
      <Text
        style={{
          fontFamily: 'JetBrainsMono_600SemiBold',
          fontSize: 16,
          color: over ? OVER_PLAN : '#e4e4e7',
        }}
      >
        {minutesToHours(time.countedMinutes)}
      </Text>
      {over ? (
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 11,
            color: '#a1a1aa',
          }}
        >
          of {minutesToHours(time.plannedMinutes)} planned
        </Text>
      ) : null}
      {under ? (
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 11,
            color: UNDER_PLAN,
          }}
        >
          {underPlanLabel(time.trackedMinutes ?? 0)}
        </Text>
      ) : null}
    </View>
  )
}

function MetaItem({ children }: { children: React.ReactNode }) {
  return (
    <Text
      style={{
        fontFamily: 'JetBrainsMono_400Regular',
        fontSize: 13,
        color: '#71717a',
        marginRight: 12,
      }}
    >
      {children}
    </Text>
  )
}
