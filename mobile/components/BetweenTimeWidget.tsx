import {
  BETWEEN_GUARD_SECONDS,
  BETWEEN_LABEL,
  betweenSeconds,
  type BetweenState,
} from '@dtn/shared/between'
import { useBetweenTimer } from '@dtn/shared/queries'
import { formatTimerSeconds } from '@dtn/shared/timer-utils'
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import { PauseIcon, PlayIcon, SlidersIcon } from './icons'
import { PulseDot } from './PulseDot'
import { TimerAdjustModal } from './TimerAdjustModal'
import { GuardButton } from './TimerWidget'

const ACCENT = '#34d399'
const STREAK = '#f59e0b'

// Between Time (ADR-0009): the clock while nothing is Selected, above the Top
// Tasks. Same face and controls as the Focus View's compact TimerWidget
// (parity with web), plus its own 5-minute guard offering to clear it.
export function BetweenTimeWidget({ between }: { between: BetweenState }) {
  const timer = useBetweenTimer()
  const running = !!between.startedAt

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [running])
  const seconds = betweenSeconds(between, now)

  const [adjustOpen, setAdjustOpen] = useState(false)
  const add = (sec: number) => timer.mutate({ kind: 'add', seconds: sec })
  const clear = () => timer.mutate({ kind: 'reset' })

  const tripped = seconds >= BETWEEN_GUARD_SECONDS
  const [kept, setKept] = useState(false)
  useEffect(() => {
    if (!tripped) setKept(false)
  }, [tripped])

  const mono = 'JetBrainsMono_400Regular'

  return (
    <View style={{ marginBottom: 24 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          alignSelf: 'center',
          gap: 24,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: running ? ACCENT : '#3f3f46',
          backgroundColor: 'rgba(24,24,27,0.75)',
          paddingHorizontal: 20,
          paddingVertical: 12,
        }}
      >
        <View style={{ gap: 4 }}>
          <Text
            style={{
              fontFamily: mono,
              fontSize: 10,
              letterSpacing: 2.5,
              textTransform: 'uppercase',
              color: '#71717a',
            }}
          >
            {BETWEEN_LABEL}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {running && <PulseDot color={ACCENT} />}
            <Text
              style={{
                fontFamily: 'JetBrainsMono_700Bold',
                color: running ? ACCENT : '#fafafa',
                fontSize: 30,
                lineHeight: 34,
                includeFontPadding: false,
              }}
            >
              {formatTimerSeconds(seconds)}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable
            onPress={() => setAdjustOpen(true)}
            accessibilityLabel="Adjust Between Time"
            style={({ pressed }) => ({
              width: 36,
              height: 36,
              borderRadius: 18,
              borderWidth: 1,
              borderColor: '#27272a',
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <SlidersIcon />
          </Pressable>
          <Pressable
            onPress={() => timer.mutate({ kind: running ? 'pause' : 'start' })}
            accessibilityLabel={
              running ? 'Pause Between Time' : 'Resume Between Time'
            }
            style={({ pressed }) => ({
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: running
                ? pressed
                  ? '#d97706'
                  : 'rgba(251,191,36,0.9)'
                : pressed
                  ? '#e4e4e7'
                  : '#fafafa',
            })}
          >
            {running ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
          </Pressable>
        </View>
      </View>
      <Text
        style={{
          fontFamily: mono,
          fontSize: 11,
          color: '#52525b',
          marginTop: 8,
          paddingHorizontal: 4,
          textAlign: 'center',
        }}
      >
        Goes to the next task you start.
      </Text>

      {tripped && !kept && (
        <View
          accessibilityRole="alert"
          style={{
            marginTop: 12,
            paddingHorizontal: 12,
            paddingVertical: 10,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: 'rgba(245,158,11,0.4)',
            backgroundColor: 'rgba(245,158,11,0.08)',
            gap: 8,
          }}
        >
          <Text style={{ fontFamily: mono, color: STREAK, fontSize: 12 }}>
            Between tasks for {formatTimerSeconds(seconds)} — still deciding?
            Clear it or pick a task.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <GuardButton label="Clear it" onPress={clear} />
            <GuardButton label="Custom…" onPress={() => setAdjustOpen(true)} />
            <GuardButton label="Keep it" dim onPress={() => setKept(true)} />
          </View>
        </View>
      )}

      <TimerAdjustModal
        open={adjustOpen}
        seconds={seconds}
        disabled={false}
        onAdd={(m) => add(m * 60)}
        onClear={() => {
          clear()
          setAdjustOpen(false)
        }}
        onClose={() => setAdjustOpen(false)}
      />
    </View>
  )
}
