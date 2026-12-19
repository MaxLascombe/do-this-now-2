import { useClerk } from '@clerk/clerk-expo'
import {
  bootFailure,
  CLERK_LOAD_TIMEOUT_MS,
  type ClerkLoadStatus,
} from '@dtn/shared/boot'
import { useNetInfo } from '@react-native-community/netinfo'
import * as Updates from 'expo-updates'
import { type ReactNode, useEffect, useState } from 'react'
import { DevSettings, Pressable, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

const MESSAGES = {
  clerk_failed: 'Sign-in service failed to load.',
  clerk_timeout: 'Sign-in service is taking too long to respond.',
} as const

async function reloadApp() {
  try {
    await Updates.reloadAsync()
  } catch {
    DevSettings.reload()
  }
}

export function BootGate({ children }: { children: ReactNode }) {
  const clerk = useClerk() as unknown as { status?: ClerkLoadStatus }
  const status = clerk.status
  const { isConnected } = useNetInfo()
  const [timedOut, setTimedOut] = useState(false)

  useEffect(() => {
    if (status === 'ready' || status === 'degraded') return
    const t = setTimeout(() => setTimedOut(true), CLERK_LOAD_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [status])

  const failure = bootFailure({
    status,
    elapsedMs: timedOut ? CLERK_LOAD_TIMEOUT_MS : 0,
    online: isConnected !== false,
  })
  if (!failure) return <>{children}</>

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#0a0a0a' }}>
      <View
        accessibilityRole="alert"
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 18,
          paddingHorizontal: 32,
        }}
      >
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 12,
            letterSpacing: 4,
            color: '#71717a',
            textTransform: 'uppercase',
          }}
        >
          Can’t load
        </Text>
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 15,
            color: '#d4d4d8',
            textAlign: 'center',
          }}
        >
          {MESSAGES[failure]}
        </Text>
        <Text
          style={{
            fontFamily: 'JetBrainsMono_400Regular',
            fontSize: 11,
            color: '#52525b',
            textAlign: 'center',
          }}
        >
          {`${failure} · update ${Updates.updateId?.slice(0, 8) ?? 'embedded'}`}
        </Text>
        <Pressable
          onPress={() => void reloadApp()}
          accessibilityRole="button"
          accessibilityLabel="Retry"
          style={({ pressed }) => ({
            marginTop: 8,
            paddingVertical: 12,
            paddingHorizontal: 24,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: '#27272a',
            backgroundColor: pressed ? 'rgba(255,255,255,0.05)' : 'transparent',
          })}
        >
          <Text
            style={{
              fontFamily: 'JetBrainsMono_400Regular',
              fontSize: 15,
              color: '#d4d4d8',
            }}
          >
            Retry
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  )
}
