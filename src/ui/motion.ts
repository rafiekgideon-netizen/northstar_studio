import type { Transition } from 'motion/react'
export const durations = { check: 100, tab: 150, month: 180, close: 165, paid: 520, reorder: 190 } as const
export const ease = [0.2, 0, 0, 1] as const
export const sheetSpring = {
  type: 'spring',
  stiffness: 520,
  damping: 42,
  mass: 1,
} as const satisfies Transition
export const sheetClose: Transition = { duration: durations.close / 1000, ease: [0.4, 0, 1, 1] }
export const settle = { duration: durations.reorder / 1000, ease } as const satisfies Transition
export function pulse(kind: 'paid' | 'check', enabled: boolean) {
  if (enabled && (navigator.userActivation?.isActive ?? true) && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(kind === 'paid' ? [15, 40, 25] : 10)
    } catch {
      /* Optional device feedback is never required to commit. */
    }
  }
}
