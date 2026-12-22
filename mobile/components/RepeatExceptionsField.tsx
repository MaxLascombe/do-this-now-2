import { dateString, newSafeDate } from '@dtn/shared/helpers'
import {
  formatExceptionRange,
  sanitizeRepeatExceptions,
} from '@dtn/shared/repeat-exceptions'
import type { RepeatException } from '@dtn/shared/repeat-exceptions'
import DateTimePicker from '@react-native-community/datetimepicker'
import { format } from 'date-fns'
import { useState } from 'react'
import { Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

// The TaskForm's "Except" section (CONTEXT.md), mirroring web's
// RepeatExceptionsField: the ranges as removable chips, plus "＋ Add" which
// opens a sheet with the platform date picker for the from/to days (the
// same native picker the Due date uses — a Platform Idiom, ADR-0005).

const mono = 'JetBrainsMono_400Regular'
const monoBold = 'JetBrainsMono_700Bold'

export function RepeatExceptionsField({
  value,
  onChange,
}: {
  value: RepeatException[]
  onChange: (next: RepeatException[]) => void
}) {
  const [open, setOpen] = useState(false)
  const today = () => newSafeDate(dateString(new Date()))
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState(today)
  // Android shows its picker as a dialog, so only one at a time.
  const [androidPicker, setAndroidPicker] = useState<null | 'start' | 'end'>(
    null,
  )

  const openSheet = () => {
    setStart(today())
    setEnd(today())
    setOpen(true)
  }
  const add = () => {
    onChange(
      sanitizeRepeatExceptions([
        ...value,
        { start: dateString(start), end: dateString(end) },
      ]),
    )
    setOpen(false)
  }
  const pickStart = (d: Date) => {
    const day = newSafeDate(dateString(d))
    setStart(day)
    if (end < day) setEnd(day)
  }
  const pickEnd = (d: Date) => {
    const day = newSafeDate(dateString(d))
    setEnd(day < start ? start : day)
  }

  return (
    <View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {value.map((r) => (
          <View
            key={`${r.start}|${r.end}`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              borderWidth: 1,
              borderColor: '#3f3f46',
              borderRadius: 999,
              paddingLeft: 12,
              paddingRight: 6,
              paddingVertical: 5,
            }}
          >
            <Text style={{ fontFamily: mono, fontSize: 13, color: '#e4e4e7' }}>
              {formatExceptionRange(r)}
            </Text>
            <Pressable
              accessibilityLabel={`Remove ${formatExceptionRange(r)}`}
              hitSlop={8}
              onPress={() => onChange(value.filter((x) => x !== r))}
            >
              <Text style={{ color: '#71717a', fontSize: 14 }}>✕</Text>
            </Pressable>
          </View>
        ))}
        <Pressable
          onPress={openSheet}
          style={{
            borderWidth: 1,
            borderColor: '#27272a',
            backgroundColor: 'rgba(24,24,27,0.6)',
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 999,
          }}
        >
          <Text style={{ fontFamily: mono, fontSize: 13, color: '#a1a1aa' }}>
            ＋ Add
          </Text>
        </Pressable>
      </View>
      <Text
        style={{ fontFamily: mono, fontSize: 13, color: '#71717a', marginTop: 6 }}
      >
        occurrences inside these dates are skipped — they never count as missed
      </Text>

      <Modal
        visible={open}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setOpen(false)}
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
                fontFamily: monoBold,
                fontSize: 15,
                letterSpacing: 2,
                textTransform: 'uppercase',
                color: '#fafafa',
              }}
            >
              Except
            </Text>
            <Pressable onPress={() => setOpen(false)} hitSlop={12}>
              <Text style={{ color: '#a1a1aa', fontSize: 18 }}>✕</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
            {(['start', 'end'] as const).map((which) => {
              const date = which === 'start' ? start : end
              const label = which === 'start' ? 'From' : 'To'
              return (
                <View key={which} style={{ gap: 8 }}>
                  <Text
                    style={{
                      fontFamily: mono,
                      fontSize: 11,
                      letterSpacing: 2.5,
                      textTransform: 'uppercase',
                      color: '#71717a',
                    }}
                  >
                    {label}
                  </Text>
                  {Platform.OS === 'ios' ? (
                    <DateTimePicker
                      value={date}
                      mode="date"
                      display="compact"
                      themeVariant="dark"
                      minimumDate={which === 'end' ? start : undefined}
                      onChange={(_, selected) => {
                        if (!selected) return
                        if (which === 'start') pickStart(selected)
                        else pickEnd(selected)
                      }}
                      style={{ alignSelf: 'flex-start' }}
                    />
                  ) : (
                    <Pressable
                      onPress={() => setAndroidPicker(which)}
                      style={{
                        borderWidth: 1,
                        borderColor: '#27272a',
                        backgroundColor: 'rgba(24,24,27,0.6)',
                        borderRadius: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                      }}
                    >
                      <Text
                        style={{ fontFamily: mono, color: '#fafafa', fontSize: 15 }}
                      >
                        {format(date, 'EEEE, LLL d')}
                      </Text>
                    </Pressable>
                  )}
                </View>
              )
            })}
            {androidPicker && (
              <DateTimePicker
                value={androidPicker === 'start' ? start : end}
                mode="date"
                display="default"
                minimumDate={androidPicker === 'end' ? start : undefined}
                onChange={(_, selected) => {
                  const which = androidPicker
                  setAndroidPicker(null)
                  if (!selected) return
                  if (which === 'start') pickStart(selected)
                  else pickEnd(selected)
                }}
              />
            )}
            <Text style={{ fontFamily: mono, fontSize: 13, color: '#71717a' }}>
              skips {formatExceptionRange({
                start: dateString(start),
                end: dateString(end),
              })}
            </Text>
            <Pressable
              onPress={add}
              style={({ pressed }) => ({
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 14,
                borderRadius: 999,
                backgroundColor: pressed ? '#e4e4e7' : '#fafafa',
              })}
            >
              <Text
                style={{
                  fontFamily: monoBold,
                  color: '#0a0a0a',
                  fontSize: 16,
                  letterSpacing: 0.5,
                }}
              >
                Add
              </Text>
            </Pressable>
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </View>
  )
}
