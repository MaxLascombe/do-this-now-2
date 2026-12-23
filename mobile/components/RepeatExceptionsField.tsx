import { dateString, newSafeDate } from '@dtn/shared/helpers'
import {
  formatExceptionRange,
  nextExceptionRow,
  setExceptionRowEnd,
  setExceptionRowStart,
} from '@dtn/shared/repeat-exceptions'
import type { RepeatException } from '@dtn/shared/repeat-exceptions'
import DateTimePicker from '@react-native-community/datetimepicker'
import { format } from 'date-fns'
import { useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'

// The TaskForm's "Except" section (CONTEXT.md), mirroring web's
// RepeatExceptionsField: each range is an inline From/To row that is in
// form state as soon as it exists — "＋" adds a row, ✕ removes one,
// "Remove all" clears them. The days use the platform date picker the Due
// date uses (compact on iOS, a dialog on Android — a Platform Idiom,
// ADR-0005). TaskForm sanitizes the rows on submit.

const mono = 'JetBrainsMono_400Regular'

type Which = 'start' | 'end'

export function RepeatExceptionsField({
  value,
  onChange,
}: {
  value: RepeatException[]
  onChange: (next: RepeatException[]) => void
}) {
  // Android shows its picker as a dialog, so only one at a time.
  const [androidPicker, setAndroidPicker] = useState<null | {
    index: number
    which: Which
  }>(null)

  const pick = (index: number, which: Which, d: Date) => {
    const row = value[index]
    if (!row) return
    const key = dateString(d)
    const next =
      which === 'start'
        ? setExceptionRowStart(row, key)
        : setExceptionRowEnd(row, key)
    onChange(value.map((r, j) => (j === index ? next : r)))
  }

  const dayButton = (index: number, which: Which, key: string) =>
    Platform.OS === 'ios' ? (
      <DateTimePicker
        value={newSafeDate(key)}
        mode="date"
        display="compact"
        themeVariant="dark"
        minimumDate={
          which === 'end' ? newSafeDate(value[index].start) : undefined
        }
        accessibilityLabel={`${which === 'start' ? 'Skip from' : 'Skip until'} (range ${index + 1})`}
        onChange={(_, selected) => {
          if (selected) pick(index, which, selected)
        }}
      />
    ) : (
      <Pressable
        accessibilityLabel={`${which === 'start' ? 'Skip from' : 'Skip until'} (range ${index + 1})`}
        onPress={() => setAndroidPicker({ index, which })}
        style={{
          borderWidth: 1,
          borderColor: '#27272a',
          backgroundColor: 'rgba(24,24,27,0.6)',
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 8,
        }}
      >
        <Text style={{ fontFamily: mono, color: '#fafafa', fontSize: 14 }}>
          {format(newSafeDate(key), 'LLL d, yyyy')}
        </Text>
      </Pressable>
    )

  const androidRow = androidPicker ? value[androidPicker.index] : undefined

  return (
    <View>
      {value.length > 0 && (
        <View style={{ gap: 8, marginBottom: 8 }}>
          {value.map((r, i) => (
            <View
              key={i}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
            >
              {dayButton(i, 'start', r.start)}
              <Text style={{ fontFamily: mono, fontSize: 13, color: '#71717a' }}>
                to
              </Text>
              {dayButton(i, 'end', r.end)}
              <Pressable
                accessibilityLabel={`Remove ${formatExceptionRange(r)}`}
                hitSlop={8}
                onPress={() => onChange(value.filter((_, j) => j !== i))}
                style={{ marginLeft: 'auto', paddingHorizontal: 6 }}
              >
                <Text style={{ color: '#71717a', fontSize: 16 }}>✕</Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable
          accessibilityLabel="Add a date range"
          onPress={() => onChange([...value, nextExceptionRow(value)])}
          style={{
            borderWidth: 1,
            borderColor: '#27272a',
            backgroundColor: 'rgba(24,24,27,0.6)',
            width: 34,
            height: 34,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 999,
          }}
        >
          <Text style={{ fontFamily: mono, fontSize: 15, color: '#a1a1aa' }}>
            ＋
          </Text>
        </Pressable>
        {value.length > 0 && (
          <Pressable
            onPress={() => onChange([])}
            hitSlop={6}
            style={{ paddingHorizontal: 10, paddingVertical: 7 }}
          >
            <Text style={{ fontFamily: mono, fontSize: 13, color: '#71717a' }}>
              Remove all
            </Text>
          </Pressable>
        )}
      </View>
      <Text
        style={{ fontFamily: mono, fontSize: 13, color: '#71717a', marginTop: 6 }}
      >
        occurrences inside these dates are skipped — they never count as missed
      </Text>

      {androidPicker && androidRow && (
        <DateTimePicker
          value={newSafeDate(
            androidPicker.which === 'start' ? androidRow.start : androidRow.end,
          )}
          mode="date"
          display="default"
          minimumDate={
            androidPicker.which === 'end'
              ? newSafeDate(androidRow.start)
              : undefined
          }
          onChange={(_, selected) => {
            const { index, which } = androidPicker
            setAndroidPicker(null)
            if (selected) pick(index, which, selected)
          }}
        />
      )}
    </View>
  )
}
