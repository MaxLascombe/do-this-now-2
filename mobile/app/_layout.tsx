import { ClerkProvider, useAuth, useClerk } from "@clerk/clerk-expo";
import { initStuckDismissals } from "@dtn/shared/stuck";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Feather } from "@expo/vector-icons";
import {
  Caveat_500Medium,
  Caveat_600SemiBold,
} from "@expo-google-fonts/caveat";
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_500Medium,
  JetBrainsMono_600SemiBold,
  JetBrainsMono_700Bold,
} from "@expo-google-fonts/jetbrains-mono";
import { useFonts } from "expo-font";
import { Stack, type ErrorBoundaryProps } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { AppState, Text, TextInput } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { BootGate } from "../components/BootGate";
import { ClockKeeper } from "../components/ClockKeeper";
import { ErrorScreen } from "../components/ErrorScreen";
import { SignInScreen } from "../components/SignInScreen";
import { ToastProvider } from "../components/ToastProvider";
import { UndoAffordances } from "../components/UndoAffordances";
import {
  getAuthFailureCount,
  MobileApiAndQuery,
  onAuthFailureCount,
  resetAuthFailures,
} from "../lib/api-client";
import { NotificationPlanner } from "../components/NotificationPlanner";
import { useLockScreenSync } from "../lib/lockscreen";
import { withTimeout } from "@dtn/shared/boot";
import { recoverSession } from "@dtn/shared/session-recovery";
import { tokenCache } from "../lib/token-cache";

// expo-router renders this for any uncaught render error in the tree.
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <ErrorScreen {...props} />;
}

// Hook host — must sit inside ClerkProvider to read the session.
function LockScreenSync() {
  useLockScreenSync();
  return null;
}

// ADR-0007 (never sign-in on resume): the login screen has exactly two
// triggers — a client holding NO session at all (first launch, after an
// explicit sign-out), or the API answering unauthenticated repeatedly to
// requests that carried a token. Everything else — token refreshes,
// resume flickers, setActive retries — keeps the app rendered on cached
// data, indefinitely, like offline. There is NO timeout that flips to
// the login page: every previous incarnation of this overlay leaked
// through its timeout on slow networks.
//
// And whenever the overlay IS up, it keeps trying to recover in the
// background (reload the Clerk client + setActive) — on a backoff and on
// every return to the foreground — so a stale "signed out" view heals by
// itself instead of needing a quit-and-reopen.
const DEFINITIVE_AUTH_FAILURES = 3;
const RECOVERY_ATTEMPT_TIMEOUT_MS = 10_000;

function SignedOutOverlay() {
  const { isLoaded, isSignedIn } = useAuth();
  const clerk = useClerk();
  const [authFailures, setAuthFailuresState] = useState(getAuthFailureCount());
  useEffect(() => onAuthFailureCount(setAuthFailuresState), []);

  // Signed in again: the old 401 streak is history. Without this, a later
  // flicker would show the login screen immediately on stale failures.
  useEffect(() => {
    if (isSignedIn) resetAuthFailures();
  }, [isSignedIn]);

  // While signed out, keep recovering in the background with backoff —
  // quietly, until isSignedIn flips (which unmounts this effect). Covers
  // both the resume flicker and a stale client that only a fresh /client
  // fetch can fix.
  useEffect(() => {
    if (!isLoaded || isSignedIn) return;
    let cancelled = false;
    let inFlight = false;
    let delay = 800;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        // A request iOS froze mid-flight (the app was suspended in the
        // background) can hang for minutes; without a cap, inFlight would
        // swallow the foreground retry below and leave the login screen up.
        // Timing out only frees the slot for the next try — it never shows
        // the login screen (ADR-0007).
        await withTimeout(
          recoverSession(clerk),
          RECOVERY_ATTEMPT_TIMEOUT_MS,
          () => new Error("session recovery timed out"),
        );
      } catch {
        // retry below
      } finally {
        inFlight = false;
      }
    };
    const loop = async () => {
      await attempt();
      if (cancelled) return;
      delay = Math.min(delay * 2, 30_000);
      timer = setTimeout(loop, delay);
    };
    timer = setTimeout(loop, delay);
    // Coming back to the foreground is exactly when this state shows up —
    // retry right away instead of waiting out the backoff.
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void attempt();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      sub.remove();
    };
  }, [isLoaded, isSignedIn, clerk]);

  if (!isLoaded || isSignedIn) return null;
  const hasAnySession =
    (clerk.client?.activeSessions?.length ?? 0) > 0 ||
    (clerk.client?.sessions?.length ?? 0) > 0;
  const definitivelyOut =
    !hasAnySession || authFailures >= DEFINITIVE_AUTH_FAILURES;
  if (!definitivelyOut) return null;
  return <SignInScreen />;
}

void SplashScreen.preventAutoHideAsync();

// Default to white text everywhere so we don't get black-on-black if a
// className doesn't apply for any reason.
const TextDefault = Text as unknown as { defaultProps?: { style?: object } };
TextDefault.defaultProps = TextDefault.defaultProps ?? {};
TextDefault.defaultProps.style = [
  { color: "#fff" },
  TextDefault.defaultProps.style,
];
const InputDefault = TextInput as unknown as {
  defaultProps?: { style?: object; placeholderTextColor?: string };
};
InputDefault.defaultProps = InputDefault.defaultProps ?? {};
InputDefault.defaultProps.style = [
  { color: "#fff" },
  InputDefault.defaultProps.style,
];
InputDefault.defaultProps.placeholderTextColor =
  InputDefault.defaultProps.placeholderTextColor ?? "#666";

// Mono is the default body font everywhere, matching web.
TextDefault.defaultProps.style = [
  { color: "#fff", fontFamily: "JetBrainsMono_400Regular" },
  TextDefault.defaultProps.style,
];
InputDefault.defaultProps.style = [
  { color: "#fff", fontFamily: "JetBrainsMono_400Regular" },
  InputDefault.defaultProps.style,
];

const PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY!;
if (!PUBLISHABLE_KEY) {
  throw new Error("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY missing");
}

const STUCK_DISMISSALS_KEY = "dtn-stuck-dismissed";

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    ...Feather.font,
    Caveat_500Medium,
    Caveat_600SemiBold,
    JetBrainsMono_400Regular,
    JetBrainsMono_500Medium,
    JetBrainsMono_600SemiBold,
    JetBrainsMono_700Bold,
  });

  // Stuck-task nudge dismissals are per device: load this phone's list once.
  useEffect(() => {
    const save = (next: string) =>
      void AsyncStorage.setItem(STUCK_DISMISSALS_KEY, next).catch(() => {});
    AsyncStorage.getItem(STUCK_DISMISSALS_KEY)
      .then((raw) => initStuckDismissals(raw, save))
      .catch(() => initStuckDismissals(null, save));
  }, []);

  useEffect(() => {
    if (!fontsLoaded) return;
    const t = setTimeout(() => {
      void SplashScreen.hideAsync();
    }, 100);
    return () => clearTimeout(t);
  }, [fontsLoaded]);

  if (!fontsLoaded) return null;

  return (
    <ClerkProvider publishableKey={PUBLISHABLE_KEY} tokenCache={tokenCache}>
      <SafeAreaProvider>
        <BootGate>
          <GestureHandlerRootView style={{ flex: 1, backgroundColor: "#000" }}>
            <MobileApiAndQuery>
              <ToastProvider>
                <LockScreenSync />
                <NotificationPlanner />
                <StatusBar style="light" />
                <ClockKeeper>
                  <Stack
                    screenOptions={{
                      contentStyle: { backgroundColor: "#000" },
                      headerStyle: { backgroundColor: "#000" },
                      headerTintColor: "#fff",
                      headerTitleStyle: { color: "#fff" },
                      headerBackButtonDisplayMode: "minimal",
                    }}
                  >
                    <Stack.Screen
                      name="(tabs)"
                      options={{ headerShown: false }}
                    />
                    <Stack.Screen
                      name="new-task"
                      options={{ presentation: "modal", title: "New task" }}
                    />
                    <Stack.Screen
                      name="tasks/[id]/edit"
                      options={{ presentation: "modal", title: "Edit task" }}
                    />
                    <Stack.Screen name="goals" options={{ title: "" }} />
                    <Stack.Screen
                      name="settings"
                      options={{ title: "Settings" }}
                    />
                  </Stack>
                </ClockKeeper>
                <UndoAffordances />
                {/* Overlay the sign-in screen on top when signed out. */}
                <SignedOutOverlay />
              </ToastProvider>
            </MobileApiAndQuery>
          </GestureHandlerRootView>
        </BootGate>
      </SafeAreaProvider>
    </ClerkProvider>
  );
}
