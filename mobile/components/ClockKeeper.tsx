import { useAuth } from "@clerk/clerk-expo";
import { usePathname } from "expo-router";
import { useEffect, useRef, type ReactNode } from "react";
import { AppState, View } from "react-native";

import { useClockKeeper } from "@dtn/shared/use-clock-keeper";

type Poke = () => void;

// The clock keeper (ADR-0009): while you use the app a clock runs — the
// task timer or Between Time. Wraps the whole app: any touch anywhere (on
// touch-down, which bubbles here before any press fires on release — so the
// press on Pause itself finds the clock running) or the app coming back
// to the foreground pokes it; it starts the right clock only when none runs
// and the user didn't pause it (a Pause holds until they act).
export function ClockKeeper({ children }: { children: ReactNode }) {
  const { isSignedIn } = useAuth();
  const pokeRef = useRef<Poke | null>(null);
  return (
    <View style={{ flex: 1 }} onTouchStart={() => pokeRef.current?.()}>
      {isSignedIn ? <KeeperHost pokeRef={pokeRef} /> : null}
      {children}
    </View>
  );
}

// Hook host, mounted only while signed in so it never polls without a
// session.
function KeeperHost({ pokeRef }: { pokeRef: { current: Poke | null } }) {
  const path = usePathname();
  const poke = useClockKeeper(path);
  useEffect(() => {
    pokeRef.current = poke;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") poke();
    });
    return () => {
      pokeRef.current = null;
      sub.remove();
    };
  }, [poke, pokeRef]);
  return null;
}
