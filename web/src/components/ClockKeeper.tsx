import { useRouterState } from '@tanstack/react-router'
import { useEffect } from 'react'

import { useClockKeeper } from '@dtn/shared/use-clock-keeper'

// The clock keeper (ADR-0009): while you use the app a clock runs — the
// task timer or Between Time. Any pointer or key press anywhere, or the tab
// coming back into view, pokes it; it starts the right clock only when none
// runs and the user didn't pause it (a Pause holds until they act).
// Capture phase, so it decides before the pressed control acts: the press on
// Pause itself finds the clock running and leaves it to pause.
export function ClockKeeper() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const poke = useClockKeeper(path)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') poke()
    }
    document.addEventListener('pointerdown', poke, true)
    document.addEventListener('keydown', poke, true)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('pointerdown', poke, true)
      document.removeEventListener('keydown', poke, true)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [poke])
  return null
}
