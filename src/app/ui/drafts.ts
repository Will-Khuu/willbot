import { useSyncExternalStore } from 'react'
import type { Drafts } from '@/lib/drafts'

// Kept outside React so drafts and running uploads outlive the composer, and
// typing redraws only the composer. Memory only: a reload clears it.
const NONE: Drafts = {}
let drafts = NONE
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function updateDrafts(change: (cur: Drafts) => Drafts): void {
  const next = change(drafts)
  if (next === drafts) return
  drafts = next
  for (const listener of listeners) listener()
}

export function useDrafts(): Drafts {
  return useSyncExternalStore(subscribe, () => drafts, () => NONE)
}
