import { useCallback, useEffect, useRef } from "react";

import { editingTaskIdFromPath } from "./clock";
import { useKeepClock, useSelection } from "./queries";

// The clock keeper's React half (ADR-0009, "a clock runs while you use the
// app"), shared by web and mobile. Mount it once at the root of the signed-in
// app with the current path; it returns `poke`, which the platform wires to
// every interaction (pointer/key on web, touch on mobile) and to coming back
// to the foreground. It also runs on its own when the app opens (first
// selection poll) and whenever the open editor changes — opening a task's
// editor lends it the clock, leaving gives it back. A Pause the user made
// holds: then it starts nothing (planClock).
export function useClockKeeper(path: string, enabled = true): () => void {
  const keep = useKeepClock();
  const selection = useSelection();
  const editingTaskId = editingTaskIdFromPath(path);
  const editingRef = useRef(editingTaskId);
  editingRef.current = editingTaskId;
  const keepRef = useRef(keep);
  keepRef.current = keep;

  const poke = useCallback(() => {
    if (enabled) keepRef.current(editingRef.current);
  }, [enabled]);

  const loaded = selection.data !== undefined;
  useEffect(() => {
    if (loaded) poke();
  }, [loaded, editingTaskId, poke]);

  return poke;
}
