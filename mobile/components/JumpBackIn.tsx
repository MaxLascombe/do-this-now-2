import { useJumpBack, useTaskTimer } from '@dtn/shared/queries'
import { useTimeSpentLabel } from '@dtn/shared/use-time-spent'
import type { TimerFields } from '@dtn/shared/timer-utils'
import { Pressable, Text, View } from 'react-native'

import { PlayIcon } from './icons'

// Port of web's JumpBackIn (CONTEXT.md "Jump Back In"): the last three
// Selected tasks other than the current one. Tapping one selects it and starts
// its timer; the task just left slides onto the top. Home only, both views.
// Looks follow web's small-screen rendering (ADR-0005), type one step larger.
export function JumpBackIn({
  onPageIds = [],
}: {
  // Tasks already visible on Home (the Top Tasks rows); never repeated here.
  onPageIds?: readonly string[]
} = {}) {
  const items = useJumpBack(onPageIds)
  const timer = useTaskTimer()

  if (items.length === 0) return null

  return (
    <View
      accessibilityLabel="Jump back in"
      style={{
        alignItems: 'center',
        paddingHorizontal: 20,
        paddingTop: 12,
      }}
    >
      <View style={{ width: '100%', maxWidth: 240 }}>
        <Text
          style={{
            marginBottom: 8,
            paddingHorizontal: 4,
            textAlign: 'center',
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 11,
            letterSpacing: 2.5,
            color: '#52525b',
            textTransform: 'uppercase',
          }}
        >
          Jump back in
        </Text>
        <View style={{ gap: 4 }}>
          {items.map((t) => (
            <Pressable
              key={t.id}
              onPress={() =>
                timer.mutate({ id: t.id, action: { kind: 'start' } })
              }
              accessibilityRole="button"
              accessibilityLabel={`Resume ${t.title}`}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: pressed ? '#52525b' : '#27272a',
                backgroundColor: pressed ? '#18181b' : 'rgba(24,24,27,0.6)',
                paddingHorizontal: 10,
                paddingVertical: 6,
              })}
            >
              <Text style={{ fontSize: 15, lineHeight: 16 }}>{t.emoji}</Text>
              <Text
                numberOfLines={1}
                style={{
                  flex: 1,
                  fontFamily: 'JetBrainsMono_400Regular',
                  fontSize: 13,
                  color: '#e4e4e7',
                }}
              >
                {t.title}
              </Text>
              <TimeSpent task={t} />
              <PlayIcon color="#71717a" size={14} />
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  )
}

// Port of web's Jump Back In chip: the rows' coarse "1h05 spent", small so
// the title keeps the room (web 10px, one step larger here per ADR-0005).
function TimeSpent({ task }: { task: TimerFields }) {
  const label = useTimeSpentLabel(task)
  if (!label) return null
  return (
    <Text
      style={{
        fontFamily: 'JetBrainsMono_400Regular',
        fontSize: 11,
        color: '#71717a',
        fontVariant: ['tabular-nums'],
      }}
    >
      {label}
    </Text>
  )
}
