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

const STATUSES: readonly string[] = ['loading', 'ready', 'degraded', 'error']

function clerkStatus(clerk: object): ClerkLoadStatus | undefined {
  const status = 'status' in clerk ? clerk.status : undefined
  return typeof status === 'string' && STATUSES.includes(status)
    ? (status as ClerkLoadStatus)
    : undefined
}

async function reloadApp() {
  try {
    await Updates.reloadAsync()
  } catch {
    DevSettings.reload()
  }
}

export function BootGate({ children }: { children: ReactNode }) {
  const status = clerkStatus(useClerk())
  const { isConnected } = useNetInfo()
  const online = isConnected !== false
  const [timedOut, setTimedOut] = useState(false)

  useEffect(() => {
    setTimedOut(false)
    if (!online || status === 'ready' || status === 'degraded') return
    const t = setTimeout(() => setTimedOut(true), CLERK_LOAD_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [status, online])

  const failure = bootFailure({
    status,
    elapsedMs: timedOut ? CLERK_LOAD_TIMEOUT_MS : 0,
    online,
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
