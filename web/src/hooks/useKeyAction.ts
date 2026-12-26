import keycode from 'keycode'
import { useCallback, useEffect, useRef } from 'react'

export type KeyAction = {
  key: string
  description: string
  action: ((e: KeyboardEvent) => void) | (() => void)
  shift?: boolean
  // When set, the action is skipped while an interactive element has focus, so
  // it doesn't hijack that control's own key handling. Used for Space (which
  // otherwise steals button activation). Letter shortcuts leave this unset and
  // fire regardless of focus.
  guardInteractive?: boolean
}

// Elements that own the Space/Enter keys themselves — a guarded shortcut must
// yield to these so tabbing to a button and pressing Space still activates it.
export const ownsActivation = (el: Element | null): boolean =>
  el instanceof HTMLButtonElement ||
  el instanceof HTMLAnchorElement ||
  (el instanceof HTMLElement &&
    (el.getAttribute('role') === 'button' || el.isContentEditable === true))

// Symbol shortcuts ('+', '/') are matched by the character the key produces
// (e.key), not by keyCode: the keyCode of a symbol differs by engine and
// layout. '=/+' is 187 in Chromium/WebKit but 61 in Gecko (Firefox, Zen), and
// '+' is its own unshifted key on many non-US layouts (171 in Gecko) or the
// numpad (107). e.key is '+' in every one of those cases, and shift is
// whatever the layout needs to type the character, so it isn't checked.
const isSymbolKey = (key: string): boolean =>
  key.length === 1 && !/[a-z0-9]/i.test(key)

// True when a keydown should trigger this action: the named key matches and
// no alt/ctrl/meta is held, with shift required to match only when specified.
export const matchesKeyAction = (
  e: Pick<
    KeyboardEvent,
    'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'which' | 'key'
  >,
  kA: KeyAction,
): boolean => {
  if (e.altKey || e.ctrlKey || e.metaKey) return false
  if (isSymbolKey(kA.key)) return e.key === kA.key
  return (
    keycode(kA.key) === e.which &&
    (kA.shift === undefined || kA.shift === e.shiftKey)
  )
}

const useKeyAction = (
  keyActions: Array<KeyAction>,
  event: 'keydown' | 'keyup' = 'keydown',
) => {
  // Read actions from a ref so a fresh array each render doesn't re-bind the listener.
  const actionsRef = useRef(keyActions)
  useEffect(() => {
    actionsRef.current = keyActions
  })

  const callback = useCallback((e: KeyboardEvent) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    )
      return
    for (const kA of actionsRef.current) {
      if (matchesKeyAction(e, kA)) {
        if (kA.guardInteractive && ownsActivation(document.activeElement))
          continue
        e.preventDefault()
        kA.action(e)
      }
    }
  }, [])

  useEffect(() => {
    document.addEventListener(event, callback)
    return () => document.removeEventListener(event, callback)
  }, [event, callback])
}

export default useKeyAction
