import {
  UNCLASSIFIED,
  isClassified,
  pickableGoals,
  toggleLink,
  type TaskLink,
} from '@dtn/shared/goals'
import { useGoals } from '@dtn/shared/queries'
import * as Haptics from 'expo-haptics'
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'

// What the task is for: one Goal, or Upkeep, or nothing. Never required. A
// render prop because "not classified" shows in the field's label row.
export function GoalPicker({
  link,
  onChange,
  children,
}: {
  link: TaskLink
  onChange: (link: TaskLink) => void
  children: (chips: ReactNode, trailing: string | undefined) => ReactNode
}) {
  const { data: goals = [] } = useGoals()
  const chip = (key: string, label: string, pick: TaskLink) => {
    const active = link.goalId === pick.goalId && link.upkeep === pick.upkeep
    return (
      <Pressable
        key={key}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={() => {
          void Haptics.selectionAsync()
          onChange(toggleLink(link, pick))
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
          {label}
        </Text>
      </Pressable>
    )
  }
  return children(
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {pickableGoals(goals, link).map((g) =>
        chip(g.id, g.name, { goalId: g.id, upkeep: false }),
      )}
      {chip('upkeep', 'Upkeep', { ...UNCLASSIFIED, upkeep: true })}
    </View>,
    isClassified(link) ? undefined : 'not classified',
  )
}
