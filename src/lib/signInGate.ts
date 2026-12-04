import { useSyncExternalStore } from 'react'

/** Tiny zero-dependency gate so App.tsx does not have to pull the entire canvas
 *  store (and its editor/SVG/PDF modules) into the unauthenticated sign-in bundle. */
let required = false
const listeners = new Set<() => void>()

export function setSignInRequiredGate(value: boolean) {
  if (required === value) return
  required = value
  for (const fn of listeners) fn()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useSignInRequired(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => required,
    () => required,
  )
}
