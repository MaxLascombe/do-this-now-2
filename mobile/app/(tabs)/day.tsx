import {
  buildDayPlan,
  describeDayWin,
  describeLeftOut,
  formatBlockTime,
  layoutDayPlan,
  type DayPlan,
} from '@dtn/shared/day-plan'
import { useProgressToday, useTopTasks } from '@dtn/shared/queries'
import { formatBedtime } from '@dtn/shared/settings'
import { minutesToHours } from '@dtn/shared/time'
import { useCallback } from 'react'
import { RefreshControl, ScrollView, Text, View } from 'react-native'

import { ErrorState } from '../../components/ErrorState'
import { PageHeading } from '../../components/PageHeading'
import { Skeleton } from '../../components/Skeleton'
import { useDate } from '../../hooks/useDate'
import { usePullRefresh } from '../../hooks/usePullRefresh'

const ACCENT = '#34d399'
const GUTTER = 56
const REGULAR = 'JetBrainsMono_400Regular'
const BOLD = 'JetBrainsMono_700Bold'

export default function Day() {
  const { data: tasks, isError: tasksError, refetch: refetchTasks } =
    useTopTasks()
  const {
    data: progress,
    isError: progressError,
    refetch: refetchProgress,
  } = useProgressToday()
  const now = useDate()
  const refetch = useCallback(
    () => Promise.all([refetchTasks(), refetchProgress()]),
    [refetchTasks, refetchProgress],
  )
  const { refreshing, onRefresh } = usePullRefresh(refetch)

  const plan = tasks && progress ? buildDayPlan({ tasks, progress, now }) : null

  return (
    <View style={{ flex: 1, backgroundColor: '#0a0a0a' }}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#fafafa"
            colors={['#fafafa']}
          />
        }
      >
        <PageHeading eyebrow="top tasks, in order">Your day</PageHeading>
        {plan ? (
          <View style={{ paddingHorizontal: 20 }}>
            <Text
              style={{
                fontFamily: REGULAR,
                fontSize: 15,
                color: plan.win.kind === 'short' ? '#a1a1aa' : ACCENT,
                marginTop: -4,
                marginBottom: 24,
              }}
            >
              {describeDayWin(plan.win)}
            </Text>
            {plan.blocks.length === 0 ? (
              <Text
                style={{
                  fontFamily: REGULAR,
                  fontSize: 15,
                  color: '#71717a',
                  textAlign: 'center',
                  marginTop: 32,
                }}
              >
                Nothing to do right now.
              </Text>
            ) : (
              <Calendar plan={plan} />
            )}
          </View>
        ) : tasksError || progressError ? (
          <ErrorState
            message="Couldn't load your day."
            onRetry={() => void refetch()}
          />
        ) : (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Loading your day"
            style={{ gap: 4, paddingLeft: 20 + GUTTER, paddingRight: 20 }}
          >
            {[60, 96, 44, 72, 120].map((height, i) => (
              <Skeleton key={i} style={{ height, borderRadius: 8 }} />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  )
}

// A row centered on `top`, so text straddles the line it labels.
const lineAt = (top: number) =>
  ({
    position: 'absolute',
    left: 0,
    right: 0,
    top: top - 10,
    height: 20,
    flexDirection: 'row',
    alignItems: 'center',
  }) as const

function Calendar({ plan }: { plan: DayPlan }) {
  const { height, blocks, hours, nowTop, winTop } = layoutDayPlan(plan)
  const leftOut = describeLeftOut(plan.leftOut)
  return (
    <>
      <View style={{ height }}>
        {hours.map(({ min, top }) => (
          <View
            key={min}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={lineAt(top)}
          >
            <Text
              style={{
                width: GUTTER,
                fontFamily: REGULAR,
                fontSize: 12,
                color: '#71717a',
              }}
            >
              {/* The now label takes the gutter when the two would overlap. */}
              {nowTop !== null && Math.abs(nowTop - top) < 14
                ? ''
                : formatBedtime(min)}
            </Text>
            <View
              style={{
                flex: 1,
                height: 1,
                backgroundColor: 'rgba(39,39,42,0.8)',
              }}
            />
          </View>
        ))}

        {blocks.map(({ block, top, height: blockHeight }) => (
          <View
            key={block.task.id}
            accessible
            accessibilityLabel={`${block.task.title}, ${formatBlockTime(block)}${block.cutOff ? ', past bedtime' : ''}`}
            style={{
              position: 'absolute',
              left: GUTTER,
              right: 0,
              top: top + 1,
              height: blockHeight - 2,
              flexDirection: 'row',
              alignItems: 'flex-start',
              gap: 8,
              overflow: 'hidden',
              borderRadius: 8,
              borderWidth: 1,
              borderStyle: block.cutOff ? 'dashed' : 'solid',
              borderColor: block.cutOff ? '#3f3f46' : '#27272a',
              backgroundColor: '#18181b',
              paddingHorizontal: 12,
              paddingVertical: 3,
            }}
          >
            <Text style={{ fontSize: 14, lineHeight: 20 }}>
              {block.task.emoji}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontFamily: REGULAR,
                fontSize: 14,
                lineHeight: 20,
                color: block.cutOff ? '#71717a' : '#e4e4e7',
              }}
            >
              {block.task.title}
            </Text>
            <Text
              style={{
                fontFamily: REGULAR,
                fontSize: 12,
                lineHeight: 20,
                color: '#71717a',
              }}
            >
              {block.cutOff ? 'past bedtime' : minutesToHours(block.minutes)}
            </Text>
          </View>
        ))}

        {nowTop !== null && (
          <View pointerEvents="none" style={lineAt(nowTop)}>
            <Text
              accessibilityLabel={`Now ${formatBedtime(plan.nowMin)}`}
              style={{
                width: GUTTER,
                fontFamily: BOLD,
                fontSize: 12,
                color: '#fafafa',
              }}
            >
              {formatBedtime(plan.nowMin)}
            </Text>
            <View style={{ flex: 1, height: 1, backgroundColor: '#fafafa' }} />
          </View>
        )}

        {winTop !== null && plan.win.kind === 'at' && (
          <View
            accessible
            accessibilityLabel={describeDayWin(plan.win)}
            style={{ ...lineAt(winTop), gap: 8 }}
          >
            <Text
              style={{
                width: GUTTER - 8,
                fontFamily: BOLD,
                fontSize: 12,
                color: ACCENT,
              }}
            >
              {formatBedtime(plan.win.minutesOfDay)}
            </Text>
            <View style={{ flex: 1, height: 2, backgroundColor: ACCENT }} />
            <Text style={{ fontFamily: BOLD, fontSize: 13, color: ACCENT }}>
              Day won
            </Text>
            <View style={{ width: 16, height: 2, backgroundColor: ACCENT }} />
          </View>
        )}
      </View>
      {leftOut && (
        <Text
          style={{
            fontFamily: REGULAR,
            fontSize: 13,
            color: '#71717a',
            marginTop: 24,
            paddingLeft: GUTTER,
          }}
        >
          {leftOut}
        </Text>
      )}
    </>
  )
}
