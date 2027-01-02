import { pickableGoals } from '@dtn/shared/goals'
import { useGoals } from '@dtn/shared/queries'
import * as Haptics from 'expo-haptics'
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'

// Picks the Goal the task serves. None picked means it serves none, so there's
// no chip for that; a second tap clears. Without goals there's nothing to pick,
// and the whole field (the render prop) stays out of the form.
export function GoalPicker({
  goalId,
  onChange,
  children,
}: {
  goalId: string | null | undefined
  onChange: (goalId: string | null) => void
  children: (chips: ReactNode) => ReactNode
}) {
  const { data: goals = [] } = useGoals()
  const choices = pickableGoals(goals, goalId)
  if (choices.length === 0) return null
  return children(
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {choices.map((g) => {
        const active = g.id === goalId
        return (
          <Pressable
            key={g.id}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => {
              void Haptics.selectionAsync()
              onChange(active ? null : g.id)
            }}
            style={{
              maxWidth: '100%',
              borderWidth: 1,
              borderColor: active ? '#f4f4f5' : '#27272a',
              backgroundColor: active ? '#fafafa' : 'rgba(24,24,27,0.6)',
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 999,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                fontFamily: 'JetBrainsMono_400Regular',
                fontSize: 15,
                color: active ? '#0a0a0a' : '#a1a1aa',
              }}
            >
              {g.name}
            </Text>
          </Pressable>
        )
      })}
    </View>,
  )
}
